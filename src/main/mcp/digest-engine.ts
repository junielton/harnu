/**
 * The auto-digest engine (memory U1 S-2; spec `docs/specs/2026-11-04-memory-u1-capture/spec.md`,
 * "The engine"). Hook edges drive it: a session that ends, compacts, or sits idle for
 * {@link LONG_IDLE_MS} is read from its whole transcript, probed for git evidence, planned with
 * {@link planDigest} (a commit, or three user turns), and written as a
 * `sessions/<date>-<id8>` digest. Every digest edge also asks for the typed handoff (`hot.md`,
 * memory U2), whether or not the gate passed: at once for a session end or a compaction, else
 * {@link HANDOFF_DEBOUNCE_MS} after the last edge of that memory. A folder outside git gets a
 * digest too (evidence `no-git`), unless its memory root is unsafe ({@link digestTargetAllowed}).
 * Only the session's own commits are evidence ({@link attributeEvidence}); what each session's
 * digest saw is persisted ({@link DigestEngineOptions.state}, `saveState`), and a catch-up pass
 * digests the quiet sessions no hook reached ({@link DigestEngine.catchUp}).
 *
 * A folder can switch its digests off. Every digest is written by one function, which asks
 * {@link DigestEngineDeps.captureRefusal} right before the write.
 *
 * Every I/O is injected ({@link DigestEngineDeps}), so the control flow is unit-tested with
 * fakes and the replay runs it with the real reader and git probe; `../memory-digest.ts`
 * supplies the live deps and subscribes it to the hook bridge.
 */

import { homedir } from 'node:os'
import type { HookTaskEvent } from '../detect/task-state-hub'
import { pickTitle, type deriveTranscriptTruth } from '../transcript-truth'
import { formatMemoryDate } from './memory-core'
import { loadCaptureIgnore } from './capture-ignore-read'
import { MemoryNotFollowedError } from './memory-folder-link'
import {
  DIGEST_GATE,
  digestSlug,
  digestTargetAllowed,
  briefSource,
  committedBy,
  digestTriggerFor,
  digestWorth,
  planDigest,
  renderDigest,
  shortSessionId,
  shouldNotifyDigestFailure,
  type DigestFileStat,
  type DigestReason,
  type DigestRefusal,
  type DigestSource,
  type DigestWorth,
  type GitEvidence,
  type HasDigest,
  type HeldBrief
} from './digest-core'
import type { TranscriptFacts } from './digest-transcript'
import { maskCapture } from './prompt-mask-core'
import { attributeEvidence, sessionWindows } from './digest-attribution'
import {
  emptyDigestState,
  pruneDigestState,
  selectCatchUp,
  type CatchUpCandidate,
  type DigestState
} from './digest-state'

/**
 * How long a session must stay idle after its last turn before an idle-triggered
 * digest fires (PRD §3.4 — "long session idle"). Long enough that a between-turns
 * pause never triggers a digest, short enough that a parked session is captured
 * while its transcript is still fresh.
 */
export const LONG_IDLE_MS = 5 * 60 * 1000

/** Idle and `completed` edges of one memory this close together make one handoff. */
export const HANDOFF_DEBOUNCE_MS = 30_000

const DAY_SEC = 86_400

/** What the engine needs to know about a session. */
export interface EngineSession {
  transcriptPath: string
  folder: string
  branch?: string
  /** `SessionEntry.created`. */
  created?: string
  summary?: string
  whatsHappening?: string
  firstPrompt?: string
}

/** The engine's I/O, injected. */
export interface DigestEngineDeps {
  resolveSession(id: string): Promise<EngineSession | null>
  readFacts(
    path: string,
    from?: { offset: number; facts: TranscriptFacts }
  ): Promise<{ facts: TranscriptFacts; offset: number }>
  readTruth(path: string): Promise<ReturnType<typeof deriveTranscriptTruth>>
  gatherGit(
    folder: string,
    sinceUnixSec: number,
    baselineHead: string | null,
    /** A rev other than `HEAD` (S-5's orphan branch, read in the owning repo). */
    rev?: string,
    /** The end of the window of an imported session. */
    untilUnixSec?: number
  ): Promise<GitEvidence>
  writeDigest(
    folder: string,
    page: string,
    entry: string,
    sessionId: string,
    imported?: ImportStamp
  ): Promise<{ ok: boolean; error?: string; detail?: string }>
  /** Why no digest of this session may be written (its folder's switch); null when it may. */
  captureRefusal(source: DigestSource): Promise<DigestRefusal | null>
  /**
   * Derives and writes the folder's `hot.md` (memory U2). `after` is work to wait for first (the
   * digest of the same edge, which the page quotes); `trailing` marks a debounced write.
   */
  writeHandoff(
    folder: string,
    sessionId: string,
    opts?: { trailing?: boolean; after?: Promise<unknown> }
  ): Promise<void>
  /** Whether the pages of this session are never sent (capture gaps S-5). */
  keptLocal?(session: {
    sessionId: string
    checkout: string
    facts: TranscriptFacts
  }): Promise<boolean>
  /** The checkout whose memory serves `folder` (S-3's unsafe-root guard checks it). */
  memoryCheckout(folder: string): Promise<string>
  /**
   * The session's subagent transcripts (`<slug>/<sessionId>/subagents/*.jsonl`), whose git calls
   * attribute commits too (S-4). Absent: the main transcript's windows only.
   */
  subagentTranscripts?(sessionId: string): Promise<string[]>
  /**
   * The file churn of exactly these commits, for evidence that attribution narrowed (S-4).
   * Absent: a narrowed digest shows no files line rather than another session's files.
   */
  commitFileStats?(folder: string, hashes: string[]): Promise<DigestFileStat[]>
  /**
   * Whether the session's folder still exists. A digest for a session whose folder is gone is
   * skipped, so the memory write can never recreate a removed worktree (S-5). Absent: no check.
   */
  folderExists?(folder: string): Promise<boolean>
  /**
   * Called when a digest could not be written (the memory write refused, or threw), at most once
   * per folder per hour (S-8). A skipped plan is not a failure and never calls it. Absent: silent.
   */
  notify?(folder: string, reason: string): void
  /** Called with the whole state after every successful digest (S-4). */
  saveState?(state: DigestState): void
  /** Whether the session already has a digest in the folder's memory dir (the catch-up sweep). */
  hasDigest?(folder: string, sessionId: string): Promise<HasDigest>
  /** The session's brief page. Absent: a brief page is written once and left as it is. */
  heldBrief?(folder: string, sessionId: string): Promise<HeldBrief | null>
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
}

/**
 * What a page about a session that ended earlier (an import, an orphan recovery) is stamped with,
 * in place of the moment and place it is written.
 */
export interface ImportStamp {
  /** The session's last activity, epoch ms. */
  at: number
  /** The session's own branch; null stamps none, never the branch checked out today. */
  branch: string | null
}

/** One older session the operator asked to digest. */
export interface ImportArgs {
  sessionId: string
  transcriptPath: string
  /** The folder the session ran in. */
  folder: string
  /** The checkout whose memory receives the digest. */
  memoryFolder: string
  /** Whether `folder` no longer exists: the orphan path. */
  gone: boolean
  branch: string | null
  /** A title for a transcript that names none. */
  title: string
  mtimeMs: number
  /** When a person or Claude last said something in it, where the transcript tells. */
  lastMessageAt?: number
  /**
   * Harnu's own fill of an empty memory (capture gaps S-5): no operator asked, so a session from
   * before its folder was turned back on stays out, and its page is marked `local only`.
   */
  automatic?: true
  /** Writes nothing: `written` says the import would write a page. */
  dryRun?: true
}

export type ImportOutcome =
  'written' | 'busy' | 'has-digest' | 'off' | 'too-short' | 'unchecked' | 'failed'

/** A session the catch-up sweep may digest, from the fleet model. */
export interface CatchUpSession extends CatchUpCandidate {
  folder: string
  transcriptPath: string
}

export interface DigestEngineOptions {
  /** The persisted state read at registration (S-4); its `scan` and `last` seed the engine. */
  state?: DigestState
}

export interface DigestEngine {
  /** Returns the digest's promise for a digest trigger (callers may ignore it), else undefined. */
  onTaskEdge(ev: HookTaskEvent): Promise<void> | undefined
  digestNow(sessionId: string, reason: DigestReason): Promise<void>
  /**
   * One catch-up pass (S-4): selects the quiet, undigested sessions among `sessions` and digests
   * each with reason `catch-up`, one after another. Returns the ids it handed to the digest. A
   * session is tried once per engine: one that cannot be written is not re-read every pass.
   */
  catchUp(sessions: readonly CatchUpSession[]): Promise<string[]>
  /**
   * Digests the transcript of a session whose folder is gone (S-5, reason `orphan`) into the
   * memory of `memoryFolder`, its owning repo. Never touches the gone folder, writes no `hot.md`
   * and keeps no state: the transcript is frozen, so "has a digest" is the dedup.
   */
  digestTranscriptInto(args: OrphanDigestArgs): Promise<void>
  /** What a session of a removed folder is worth, its commits read where the branch is left. */
  orphanWorth(a: OrphanDigestArgs): Promise<DigestWorth | null>
  /**
   * The operator's import of one older session: the same page, masking and write door as a live
   * digest, dated by the session's last activity. Writes no `hot.md` and keeps no state.
   */
  importSession(args: ImportArgs): Promise<ImportOutcome>
  /** Forget: drops the text held of the sessions `gone` names, keeping dates, ids and offsets. */
  forgetText(gone: (sessionId: string) => boolean): void
  close(): void
}

export interface OrphanDigestArgs {
  sessionId: string
  transcriptPath: string
  /** The folder the session ran in (gone): its switch still decides. */
  folder: string
  /** The owning repo: its memory receives the digest. */
  memoryFolder: string
  /** The transcript's `gitBranch`; read as a rev in the owning repo when it resolves. */
  branch: string | null
  /** The transcript's file time; dates the page when no line of it says when. */
  mtimeMs?: number
}

/**
 * Per-session state: the idle timer, where the last read stopped, what the last digest saw and
 * when it was written. What is persisted (S-4) is `kept`, `last` and `lastDigestAt`.
 */
interface SessionState {
  timer?: unknown
  /** Where this run's last read stopped. Memory only: it may hold words no digest was written from. */
  scan?: { offset: number; facts: TranscriptFacts }
  /** The read a written digest came from: the only one the state file may hold. */
  kept?: { offset: number; facts: TranscriptFacts }
  last?: { head: string | null; userTurns: number; brief?: true }
  lastDigestAt?: number
}

/** Unix seconds of an ISO time, or null when it does not parse. */
function unixSec(iso: string | null | undefined): number | null {
  const ms = iso ? Date.parse(iso) : NaN
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

export function createDigestEngine(
  deps: DigestEngineDeps,
  opts: DigestEngineOptions = {}
): DigestEngine {
  const states = new Map<string, SessionState>()
  for (const [id, e] of Object.entries(opts.state?.sessions ?? {})) {
    states.set(id, { scan: e.scan, kept: e.scan, last: e.last, lastDigestAt: e.lastDigestAt })
  }
  /** The digests running now, by session. */
  const inFlight = new Map<string, Promise<void>>()
  /** The debounced handoff waiting per memory checkout. */
  const handoffTimers = new Map<string, unknown>()
  /** When each folder last raised a failure notice (S-8). */
  const lastNoticeAt = new Map<string, number>()
  /**
   * The file time a catch-up pass last handed each session to the digest, or found nothing to
   * write for it. It takes no place again until its transcript changes.
   */
  const caughtUp = new Map<string, number>()
  let closed = false

  /** The persistable state: every session with a digest, pruned. */
  const snapshot = (): DigestState => {
    const out = emptyDigestState()
    for (const [id, s] of states) {
      if (s.last && s.kept && s.lastDigestAt !== undefined) {
        out.sessions[id] = { lastDigestAt: s.lastDigestAt, last: s.last, scan: s.kept }
      }
    }
    return pruneDigestState(out, deps.now())
  }

  /** Raises the failure notice for `folder`, unless one went out in the last hour. */
  const notifyFailure = (folder: string, reason: string): void => {
    const nowMs = deps.now()
    if (!shouldNotifyDigestFailure(lastNoticeAt.get(folder), nowMs)) return
    lastNoticeAt.set(folder, nowMs)
    try {
      deps.notify?.(folder, reason)
    } catch (err) {
      console.error('[memory-digest] failure notice failed', err)
    }
  }

  /**
   * The one door to `writeDigest`: nothing for a session whose folder has digests off, read here
   * so that a switch turned off while the digest was being built still holds. A refused write or a
   * throw is turned into a notice, and a throw still propagates.
   */
  async function writeDigestNoticing(
    folder: string,
    page: string,
    entry: string,
    id: string,
    source: DigestSource,
    imported?: ImportStamp
  ): Promise<'written' | 'failed' | DigestRefusal> {
    let res: Awaited<ReturnType<DigestEngineDeps['writeDigest']>>
    try {
      const refused = await deps.captureRefusal(source)
      if (refused) return refused
      res = await (imported
        ? deps.writeDigest(folder, page, entry, id, imported)
        : deps.writeDigest(folder, page, entry, id))
    } catch (err) {
      // A closed memory is told once for the project, never once a session.
      if (!(err instanceof MemoryNotFollowedError)) {
        notifyFailure(folder, err instanceof Error ? err.message : String(err))
      }
      throw err
    }
    if (res.ok) return 'written'
    console.warn(`[memory-digest] digest write refused (${res.error}): ${res.detail}`)
    notifyFailure(folder, [res.error, res.detail].filter(Boolean).join(': ') || 'write refused')
    return 'failed'
  }

  const stateFor = (id: string): SessionState => {
    let s = states.get(id)
    if (!s) {
      s = {}
      states.set(id, s)
    }
    return s
  }

  const clearIdle = (id: string): void => {
    const s = states.get(id)
    if (s?.timer !== undefined) {
      deps.clearTimer(s.timer)
      s.timer = undefined
    }
  }

  /** The facts of the session's subagent transcripts. */
  async function subagentFacts(id: string): Promise<TranscriptFacts[]> {
    const out: TranscriptFacts[] = []
    for (const path of (await deps.subagentTranscripts?.(id)) ?? []) {
      out.push((await deps.readFacts(path)).facts)
    }
    return out
  }

  /** Whether the session, or a subagent of it, ran a git command that can change history. */
  async function ranGit(id: string, facts: TranscriptFacts): Promise<boolean> {
    return sessionWindows(facts, await subagentFacts(id), deps.now()).length > 0
  }

  /** A git call is asked after only where it can change what the session is worth. */
  async function gitCallStandsIn(
    id: string,
    facts: TranscriptFacts,
    git: GitEvidence
  ): Promise<boolean> {
    if (git.kind === 'repo' || facts.userTurns >= DIGEST_GATE.minUserTurns) return false
    return ranGit(id, facts)
  }

  /**
   * Narrows `repo` evidence to the commits whose committer time falls inside one of the session's
   * git-call windows, its subagents' included (S-4, D-5). The rest are counted, not listed.
   */
  async function attribute(
    id: string,
    folder: string,
    git: GitEvidence,
    facts: TranscriptFacts
  ): Promise<{ git: GitEvidence; otherCommits: number }> {
    if (git.kind !== 'repo' || git.commits.length === 0) return { git, otherCommits: 0 }
    const subagents = await subagentFacts(id)
    const attributed = attributeEvidence(git, facts, sessionWindows(facts, subagents, deps.now()))
    let out = attributed.git
    if (attributed.narrowed && out.kind === 'repo' && out.commits.length > 0) {
      const hashes = out.commits.map((c) => c.hash)
      const fileStats = deps.commitFileStats ? await deps.commitFileStats(folder, hashes) : []
      out = { ...out, fileStats }
    }
    return { git: out, otherCommits: attributed.others }
  }

  /**
   * The page a short session's entry goes to (S-2): its own brief page, or `today` without one.
   * `'full'` when it has a full page, which gets no brief entry on top; null when its brief page
   * already tells the session as it is now.
   */
  async function briefTarget(
    folder: string,
    id: string,
    facts: TranscriptFacts,
    today: string
  ): Promise<{ page: string } | 'full' | null> {
    const has = await deps.hasDigest?.(folder, id)
    if (!has) return { page: today }
    if (has === true) return 'full'
    const held = await deps.heldBrief?.(folder, id)
    if (!held || held.full || held.from === briefSource(facts)) return null
    return { page: held.page ?? today }
  }

  /** `tell` answers, as soon as it is known, whether this is a short session's digest. */
  async function runDigest(
    id: string,
    reason: DigestReason,
    tell: (short: boolean) => void
  ): Promise<void> {
    const session = await deps.resolveSession(id)
    if (!session) return
    // A removed worktree: writing its memory would recreate the folder. Only the orphan path
    // (`digestTranscriptInto`) digests such a session, and only into the owning repo.
    if (deps.folderExists && !(await deps.folderExists(session.folder))) {
      console.log(`[memory-digest] skipped: folder gone ${session.folder}`)
      return
    }
    const st = stateFor(id)

    const scan = await deps.readFacts(session.transcriptPath, st.scan)
    st.scan = scan
    const { facts } = scan
    if (!facts.answered || facts.userTurns >= DIGEST_GATE.minUserTurns) tell(false)

    const since =
      unixSec(facts.firstAt) ?? unixSec(session.created) ?? Math.floor(deps.now() / 1000) - DAY_SEC
    let git = await deps.gatherGit(session.folder, since, st.last?.head ?? null)

    // Only the session's own commits are evidence (S-4, D-5); the rest are counted.
    const own = await attribute(id, session.folder, git, facts)
    git = own.git
    const otherCommits = own.otherCommits

    const standsIn = await gitCallStandsIn(id, facts, git)
    const plan = planDigest({ facts, git, last: st.last ?? null, ranGit: standsIn })
    if (plan.action === 'skip') return
    // Never write a digest into the home directory, the filesystem root, or Claude Code's or
    // the global memory layer's data (S-3); a git checkout is checked as well as a plain folder.
    const checkout = await deps.memoryCheckout(session.folder)
    if (!digestTargetAllowed(checkout, homedir())) {
      console.log(`[memory-digest] skipped: unsafe memory root ${checkout}`)
      return
    }
    const nowMs = deps.now()
    const date = formatMemoryDate(nowMs)
    let digestPage = `sessions/${digestSlug(date, id)}`
    if (plan.brief) {
      const target = await briefTarget(session.folder, id, facts, digestPage)
      // A session with a full page is no short one: its edge writes the handoff.
      tell(target !== 'full')
      if (target === 'full' || target === null) return
      digestPage = target.page
    }
    tell(false)

    const truth = await deps.readTruth(session.transcriptPath)
    // Sanitized here too (S-1b), before the digest page quotes it.
    const title = maskCapture(
      pickTitle(truth.titles) ||
        session.summary ||
        session.whatsHappening ||
        truth.titles.taskSummary ||
        session.firstPrompt ||
        `Session ${shortSessionId(id)}`
    )
    const branch = session.branch || undefined
    const awaySummary = truth.awaySummary || undefined
    const lastPrompt = truth.titles.lastPrompt || undefined
    const entry = renderDigest({
      date,
      title,
      ...(branch ? { branch } : {}),
      sessionShort: shortSessionId(id),
      reason,
      plan,
      git,
      ignore: await loadCaptureIgnore(session.folder, checkout),
      facts,
      ...(awaySummary ? { awaySummary } : {}),
      ...(truth.titles.taskSummary ? { taskSummary: truth.titles.taskSummary } : {}),
      ...(lastPrompt ? { lastPrompt } : {}),
      ...(otherCommits > 0 ? { otherCommits } : {}),
      ...((await deps.keptLocal?.({ sessionId: id, checkout, facts }))
        ? { localOnly: true as const }
        : {})
    })

    const source = { folder: session.folder, lastAt: facts.lastAt }
    if ((await writeDigestNoticing(session.folder, digestPage, entry, id, source)) !== 'written') {
      return
    }

    const head = git.kind === 'repo' ? git.head : null
    st.kept = scan
    st.last = { head, userTurns: facts.userTurns, ...(plan.brief ? { brief: true } : {}) }
    st.lastDigestAt = deps.now()
    deps.saveState?.(snapshot())
  }

  /** Runs `job` as the session's one digest, unless one is already running. */
  async function exclusively(id: string, job: () => Promise<void>, failure: string): Promise<void> {
    if (closed || inFlight.has(id)) return
    const run = (async () => {
      try {
        await job()
      } catch (err) {
        console.error(failure, err)
      } finally {
        inFlight.delete(id)
      }
    })()
    inFlight.set(id, run)
    await run
  }

  /** Per session, whether the digest last started turns out to be a short session's. */
  const shortness = new Map<string, Promise<boolean>>()

  function digestNow(id: string, reason: DigestReason): Promise<void> {
    const job = (): Promise<void> => {
      let tell!: (short: boolean) => void
      shortness.set(id, new Promise<boolean>((resolve) => (tell = resolve)))
      return runDigest(id, reason, tell).finally(() => tell(false))
    }
    return exclusively(id, job, '[memory-digest] digest failed')
  }

  const cancelHandoff = (checkout: string): void => {
    const timer = handoffTimers.get(checkout)
    if (timer !== undefined) deps.clearTimer(timer)
    handoffTimers.delete(checkout)
  }

  /**
   * The handoff of one digest edge. `atOnce` writes now; else the write waits for the last edge
   * of this memory and is built from that edge's session.
   */
  async function handoff(
    id: string,
    after: Promise<void>,
    atOnce: boolean,
    joined: boolean
  ): Promise<void> {
    const write = deps.writeHandoff.bind(deps)
    try {
      const session = await deps.resolveSession(id)
      if (!session) return
      if (deps.folderExists && !(await deps.folderExists(session.folder))) return
      const checkout = await deps.memoryCheckout(session.folder)
      if (closed || !digestTargetAllowed(checkout, homedir())) return
      const short = shortness.get(id)
      const go = async (): Promise<void> => {
        // A short session never moves `hot.md` (S-2): its edge neither writes nor cancels a
        // write another session is waiting for.
        if ((await short) || closed) return
        cancelHandoff(checkout)
        if (atOnce) return write(session.folder, id, { after })
        // The callback hands back the write's promise so a caller holding the timer can await it.
        const fire = (): Promise<void> => {
          handoffTimers.delete(checkout)
          return write(session.folder, id, { trailing: true, after })
        }
        handoffTimers.set(checkout, deps.setTimer(fire, HANDOFF_DEBOUNCE_MS))
      }
      // An edge that joined a running digest does not hold its caller until that digest answers.
      if (!joined) return await go()
      void go().catch((err) => console.error('[memory:handoff] edge failed', err))
    } catch (err) {
      console.error('[memory:handoff] edge failed', err)
    }
  }

  /** One digest edge: the digest, and the handoff that quotes it. */
  async function digestEdge(id: string, reason: DigestReason, atOnce: boolean): Promise<void> {
    const joined = inFlight.has(id)
    const run = digestNow(id, reason)
    await Promise.all([run, handoff(id, inFlight.get(id) ?? run, atOnce, joined)])
  }

  /** A rev that is safe to hand to git: a branch name, never an option or a range. */
  const safeBranch = (b: string): boolean => /^[A-Za-z0-9._/+@-]+$/.test(b) && !b.startsWith('-')

  async function orphanEvidence(
    a: OrphanDigestArgs,
    facts: TranscriptFacts
  ): Promise<{ branch: string | null; git: GitEvidence; otherCommits: number; failed?: true }> {
    // `HEAD` is what a detached checkout records, not a branch of the session's own.
    const branch = a.branch && a.branch !== 'HEAD' ? a.branch : null

    // The folder is gone: its git is not reachable. When the transcript's branch still resolves
    // in the owning repo, that branch's commits are the evidence (D-10); otherwise none is claimed.
    if (branch && safeBranch(branch)) {
      const since = unixSec(facts.firstAt) ?? Math.floor(deps.now() / 1000) - DAY_SEC
      const probed = await deps.gatherGit(a.memoryFolder, since, null, branch)
      // The owning repo is a checkout: saying it is none is a failure too.
      const failed = probed.kind !== 'repo' || probed.failed ? { failed: true as const } : {}
      if (probed.kind === 'repo' && probed.head !== null) {
        const own = await attribute(a.sessionId, a.memoryFolder, probed, facts)
        return { branch, ...own, ...failed }
      }
      return { branch, git: { kind: 'unavailable' }, otherCommits: 0, ...failed }
    }
    return { branch, git: { kind: 'unavailable' }, otherCommits: 0 }
  }

  async function orphanWorth(a: OrphanDigestArgs): Promise<DigestWorth | null> {
    const { facts } = await deps.readFacts(a.transcriptPath)
    const { userTurns, answered } = facts
    if (userTurns >= DIGEST_GATE.minUserTurns) return 'full'
    const ran = await ranGit(a.sessionId, facts)
    let committed = false
    if (ran) {
      const { git, failed } = await orphanEvidence(a, facts)
      // No answer is given from a failure, so that none is remembered.
      if (failed) throw new Error('git did not answer')
      committed = committedBy(git, ran)
    }
    return digestWorth({ committed, userTurns, answered })
  }

  async function runOrphanDigest(a: OrphanDigestArgs): Promise<void> {
    const id = a.sessionId
    const { facts } = await deps.readFacts(a.transcriptPath)

    const { branch, git, otherCommits, failed } = await orphanEvidence(a, facts)
    // A short session's page would stand on the failure for good: the next gather asks again.
    if (failed && facts.userTurns < DIGEST_GATE.minUserTurns) return
    const standsIn = await gitCallStandsIn(id, facts, git)

    const plan = planDigest({ facts, git, last: null, orphan: true, ranGit: standsIn })
    if (plan.action === 'skip') return
    const checkout = await deps.memoryCheckout(a.memoryFolder)
    if (!digestTargetAllowed(checkout, homedir())) {
      console.log(`[memory-digest] skipped: unsafe memory root ${checkout}`)
      return
    }

    const truth = await deps.readTruth(a.transcriptPath)
    const title = maskCapture(
      pickTitle(truth.titles) || truth.titles.taskSummary || `Session ${shortSessionId(id)}`
    )
    // Recovered long after it ran, so dated and stamped as the session, never as today.
    const at = Date.parse(facts.lastAt ?? '') || (a.mtimeMs ?? deps.now())
    const date = formatMemoryDate(at)
    let digestPage = `sessions/${digestSlug(date, id)}`
    if (plan.brief) {
      const target = await briefTarget(a.memoryFolder, id, facts, digestPage)
      if (target === 'full' || target === null) return
      digestPage = target.page
    }
    const awaySummary = truth.awaySummary || undefined
    const lastPrompt = truth.titles.lastPrompt || undefined
    const entry = renderDigest({
      date,
      title,
      ...(branch ? { branch } : {}),
      sessionShort: shortSessionId(id),
      reason: 'orphan',
      plan,
      git,
      ignore: await loadCaptureIgnore(a.memoryFolder, checkout),
      facts,
      ...(awaySummary ? { awaySummary } : {}),
      ...(truth.titles.taskSummary ? { taskSummary: truth.titles.taskSummary } : {}),
      ...(lastPrompt ? { lastPrompt } : {}),
      ...(otherCommits > 0 ? { otherCommits } : {}),
      ...((await deps.keptLocal?.({ sessionId: id, checkout, facts }))
        ? { localOnly: true as const }
        : {})
    })
    // No `hot.md`: a removed folder's last prompt is not where the project stands now.
    await writeDigestNoticing(
      a.memoryFolder,
      digestPage,
      entry,
      id,
      { folder: a.folder, ownerRepo: a.memoryFolder, lastAt: facts.lastAt },
      { at, branch: branch && maskCapture(branch) }
    )
  }

  /**
   * The git evidence of a session that ended: the commits of its own branch inside its own time,
   * in the checkout that still has them. A branch that no longer resolves claims nothing.
   */
  async function pastEvidence(
    a: ImportArgs,
    facts: TranscriptFacts,
    gone: boolean
  ): Promise<{ git: GitEvidence; otherCommits: number; failed?: true }> {
    const dir = gone ? a.memoryFolder : a.folder
    const lastSec = unixSec(facts.lastAt) ?? Math.floor(a.mtimeMs / 1000)
    const since = unixSec(facts.firstAt) ?? lastSec - DAY_SEC
    const rev = a.branch && a.branch !== 'HEAD' && safeBranch(a.branch) ? a.branch : null
    const probed = await deps.gatherGit(dir, since - 60, null, rev ?? 'HEAD', lastSec + 60)
    // Git gave no answer: what follows from the evidence is not a no.
    const failed = 'failed' in probed && probed.failed ? { failed: true as const } : {}
    if (probed.kind !== 'repo') {
      return { git: gone ? { kind: 'unavailable' } : probed, otherCommits: 0, ...failed }
    }
    if (!rev || probed.head === null) {
      return { git: { kind: gone ? 'unavailable' : 'branch-gone' }, otherCommits: 0, ...failed }
    }
    const own = await attribute(a.sessionId, dir, probed, facts)
    let git = own.git
    // History may have been rewritten since: "none" is only true of a session that ran no git.
    if (git.kind === 'repo' && git.commits.length === 0 && (await ranGit(a.sessionId, facts))) {
      return { git: { kind: 'not-found' }, otherCommits: own.otherCommits, ...failed }
    }
    if (git.kind === 'repo' && git.commits.length > 0 && git.fileStats.length === 0) {
      const hashes = git.commits.map((c) => c.hash)
      const fileStats = deps.commitFileStats ? await deps.commitFileStats(dir, hashes) : []
      git = { ...git, fileStats }
    }
    return { git, otherCommits: own.otherCommits, ...failed }
  }

  async function runImport(a: ImportArgs): Promise<ImportOutcome> {
    const id = a.sessionId
    // Asked again here: a live digest may have landed since the sessions were counted.
    const page = await deps.hasDigest?.(a.memoryFolder, id)
    if (page === true) return 'has-digest'
    const read = (await deps.readFacts(a.transcriptPath)).facts
    const at = a.lastMessageAt ?? (Date.parse(read.lastAt ?? '') || a.mtimeMs)
    const facts = { ...read, lastAt: new Date(at).toISOString() }
    // Commits are not read yet, so a git call stands for one.
    const committed = facts.userTurns < DIGEST_GATE.minUserTurns && (await ranGit(id, facts))
    const { userTurns, answered } = facts
    if (!digestWorth({ committed, userTurns, answered })) return 'too-short'

    const truth = await deps.readTruth(a.transcriptPath)
    let gone = a.gone
    let evidence = await pastEvidence(a, facts, gone)
    // Asked now, right before the write: the folder may have gone since the count, even while git
    // was reading it, and then nothing read from it holds.
    if (!gone && deps.folderExists && !(await deps.folderExists(a.folder))) {
      gone = true
      evidence = await pastEvidence(a, facts, gone)
    }
    const { git, otherCommits } = evidence
    const standsIn = await gitCallStandsIn(id, facts, git)
    const orphan = gone ? { orphan: true } : {}
    const plan = planDigest({ facts, git, last: null, ranGit: standsIn, ...orphan })
    if (plan.action === 'skip') return evidence.failed ? 'unchecked' : 'too-short'
    const date = formatMemoryDate(at)
    let digestPage = `sessions/${digestSlug(date, id)}`
    if (plan.brief) {
      const target = await briefTarget(a.memoryFolder, id, facts, digestPage)
      // Its brief page, or a full one that landed since, is what it is due.
      if (target === 'full' || target === null) return 'has-digest'
      digestPage = target.page
    }
    if (a.dryRun) return 'written'
    const checkout = await deps.memoryCheckout(a.memoryFolder)
    if (!digestTargetAllowed(checkout, homedir())) return 'failed'
    // The memory's own folder may be what went: writing would create it again.
    if (deps.folderExists && !(await deps.folderExists(a.memoryFolder))) return 'failed'
    const title = maskCapture(
      pickTitle(truth.titles) ||
        truth.titles.taskSummary ||
        a.title ||
        `Session ${shortSessionId(id)}`
    )
    const branch = a.branch && a.branch !== 'HEAD' ? a.branch : null
    const awaySummary = truth.awaySummary || undefined
    const lastPrompt = truth.titles.lastPrompt || undefined
    const entry = renderDigest({
      date,
      title,
      ...(branch ? { branch } : {}),
      sessionShort: shortSessionId(id),
      reason: 'import',
      plan,
      git,
      ignore: await loadCaptureIgnore(a.folder, checkout),
      facts,
      ...(awaySummary ? { awaySummary } : {}),
      ...(truth.titles.taskSummary ? { taskSummary: truth.titles.taskSummary } : {}),
      ...(lastPrompt ? { lastPrompt } : {}),
      ...(otherCommits > 0 ? { otherCommits } : {}),
      ...(a.automatic || (await deps.keptLocal?.({ sessionId: id, checkout, facts }))
        ? { localOnly: true as const }
        : {})
    })
    // Always into the memory's own folder, so nothing here can create the session's folder again.
    const wrote = await writeDigestNoticing(
      a.memoryFolder,
      digestPage,
      entry,
      id,
      // The repository answers for a folder that is gone by now and has no value of its own.
      {
        folder: a.folder,
        ownerRepo: a.memoryFolder,
        lastAt: facts.lastAt,
        ...(a.automatic ? {} : { requested: true as const })
      },
      { at, branch: branch && maskCapture(branch) }
    )
    // 'before-on' comes back only for a digest nobody asked for, and is the switch's answer too.
    // 'unknown' cannot be told from off by the one who asked: nothing was written either way.
    if (wrote === 'before-on' || wrote === 'unknown') return 'off'
    return wrote
  }

  async function importSession(a: ImportArgs): Promise<ImportOutcome> {
    if (closed) return 'failed'
    if (inFlight.has(a.sessionId)) return 'busy'
    let outcome: ImportOutcome = 'failed'
    await exclusively(
      a.sessionId,
      async () => {
        outcome = await runImport(a)
      },
      '[memory-digest] import failed'
    )
    return outcome
  }

  function digestTranscriptInto(a: OrphanDigestArgs): Promise<void> {
    return exclusively(
      a.sessionId,
      () => runOrphanDigest(a),
      '[memory-digest] orphan digest failed'
    )
  }

  function onTaskEdge(ev: HookTaskEvent): Promise<void> | undefined {
    if (closed) return undefined
    const id = ev.sessionId
    switch (digestTriggerFor({ event: ev.event, taskState: ev.taskState })) {
      case 'digest-ended':
        clearIdle(id)
        // A `completed` state reached by any other event waits like an idle one.
        return digestEdge(id, 'ended', ev.event === 'SessionEnd')
      case 'digest-compact':
        clearIdle(id)
        return digestEdge(id, 'compact', true)
      case 'arm-idle': {
        clearIdle(id)
        const st = stateFor(id)
        // The callback hands back the digest's promise so a caller holding the timer can await it.
        const fire = (): Promise<void> => {
          st.timer = undefined
          return digestEdge(id, 'idle', false)
        }
        st.timer = deps.setTimer(fire, LONG_IDLE_MS)
        return undefined
      }
      case 'cancel-idle':
        clearIdle(id)
        return undefined
      case 'none':
        return undefined
    }
  }

  function close(): void {
    closed = true
    for (const id of states.keys()) clearIdle(id)
    for (const checkout of [...handoffTimers.keys()]) cancelHandoff(checkout)
    states.clear()
    shortness.clear()
    inFlight.clear()
    caughtUp.clear()
    lastNoticeAt.clear()
  }

  /** What a session under the turn gate is worth, by the evidence its digest would be given. */
  async function liveWorth(
    s: CatchUpSession,
    facts: TranscriptFacts
  ): Promise<{ worth: DigestWorth | null; failed: boolean }> {
    const { userTurns, answered } = facts
    const ran = await ranGit(s.sessionId, facts)
    let committed = false
    let failed = false
    if (ran) {
      const since = unixSec(facts.firstAt) ?? Math.floor(deps.now() / 1000) - DAY_SEC
      const baseline = states.get(s.sessionId)?.last?.head ?? null
      const probed = await deps.gatherGit(s.folder, since, baseline)
      failed = 'failed' in probed && !!probed.failed
      committed = committedBy((await attribute(s.sessionId, s.folder, probed, facts)).git, ran)
    }
    return { worth: digestWorth({ committed, userTurns, answered }), failed }
  }

  async function catchUp(sessions: readonly CatchUpSession[]): Promise<string[]> {
    if (closed) return []
    const done: string[] = []
    const read = new Map<string, Promise<TranscriptFacts>>()
    const factsOf = (s: CatchUpSession): Promise<TranscriptFacts> => {
      let facts = read.get(s.sessionId)
      if (!facts) {
        facts = deps.readFacts(s.transcriptPath).then((r) => r.facts)
        read.set(s.sessionId, facts)
      }
      return facts
    }
    try {
      const picked = await selectCatchUp(
        sessions.filter((s) => caughtUp.get(s.sessionId) !== s.mtimeMs),
        snapshot(),
        deps.now(),
        {
          hasDigest: async (s) => {
            // An unsafe memory root is never caught up: the digest would refuse it anyway, and
            // asking for its memory dir must not touch it (S-3).
            // A folder that is gone is never caught up either (the orphan gather covers it).
            if (deps.folderExists && !(await deps.folderExists(s.folder))) return true
            const checkout = await deps.memoryCheckout(s.folder)
            if (!digestTargetAllowed(checkout, homedir())) return true
            // A session the write would refuse does not take one of the pass's places. The
            // file's time is never before the last activity, so this refuses no session early.
            const lastAt = new Date(s.mtimeMs).toISOString()
            try {
              if (await deps.captureRefusal({ folder: s.folder, lastAt })) return true
            } catch (err) {
              // The switch cannot be read: it stops every session, so say it once and end the pass.
              notifyFailure(s.folder, err instanceof Error ? err.message : String(err))
              throw err
            }
            try {
              return (await deps.hasDigest?.(s.folder, s.sessionId)) === true
            } catch (err) {
              // One closed memory is left for a later pass, and the pass goes on.
              if (err instanceof MemoryNotFollowedError) return true
              throw err
            }
          },
          userTurns: async (s) => (await factsOf(s)).userTurns,
          short: async (s) => {
            const { worth, failed } = await liveWorth(s, await factsOf(s))
            // Nothing to write, or its brief page already tells it as it is.
            const current =
              worth === 'brief' &&
              (await briefTarget(s.folder, s.sessionId, await factsOf(s), '')) === null
            if (worth && !current) return worth
            // Nothing learnt from a failure is remembered.
            if (!failed) caughtUp.set(s.sessionId, s.mtimeMs)
            return null
          }
        },
        { minQuietMs: LONG_IDLE_MS, minUserTurns: DIGEST_GATE.minUserTurns }
      )
      for (const s of picked) {
        if (closed) break
        caughtUp.set(s.sessionId, s.mtimeMs)
        await digestNow(s.sessionId, 'catch-up')
        done.push(s.sessionId)
      }
    } catch (err) {
      console.error('[memory-digest] catch-up failed', err)
    }
    return done
  }

  function forgetText(gone: (sessionId: string) => boolean): void {
    for (const [id, st] of states) {
      if (!gone(id)) continue
      for (const held of [st.scan, st.kept]) {
        if (!held) continue
        Object.assign(held.facts, {
          asked: [],
          openQuestions: [],
          lastAssistantText: '',
          lastAssistantTail: ''
        })
        delete held.facts.requestedBy
      }
    }
    deps.saveState?.(snapshot())
  }

  return {
    forgetText,
    onTaskEdge,
    digestNow,
    catchUp,
    digestTranscriptInto,
    orphanWorth,
    importSession,
    close
  }
}
