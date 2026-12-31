/**
 * Boot injection of the memory handoff (memory U2, spec F-5): what a `SessionStart` of the
 * operator's own session is given as context, and the record of what was given (F-6). After the
 * handoff, or alone where there is none, come the titles of the global memory (memory U4).
 *
 * Two hooks ask (memory chapter 6, S-1): the boot hook and the recap hook, and what each is given
 * depends on the role in its URL (`hook-settings-blob.ts`). The folder switch is checked here for
 * both, never in what the other slices fill in.
 *
 * Everything that decides what the text says lives in `mcp/handoff-core.ts` and, for the global
 * block, `mcp/memory-global-core.ts`; this file reads the
 * switch, the branch, the pages, the other sessions and the transcript. It runs inside the Hook
 * Bridge's one-second budget, on a session that is waiting to start: every wait here has its own
 * shorter limit, and any failure gives the session nothing.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import { probeGitMeta } from './git-probe'
import { agentBrief } from './handoff-brief'
import { claimStart, globalStartAllowed, type StartKind } from './handoff-global'
import { compactRecap } from './handoff-recap'
import { lastAsked, mayTell, ownSession, unendedRecap } from './handoff-unended'
import type { SessionStartRole } from './hook-settings-blob'
import { atomicWriteFile } from './mcp/atomic-write'
import {
  branchKeyOf,
  checkMarks,
  handoffGenerated,
  hasDecisionRows,
  pageBranch,
  pickBootPage,
  renderBootBlock,
  renderLoneSession,
  typedPrompts,
  type NewerSession,
  type SessionPrompts
} from './mcp/handoff-core'
import { localDate } from './mcp/memory-entries'
import { buildGlobalHandoffBlock, GLOBAL_BLOCK_JOINER } from './mcp/memory-global-core'
import { globalRoot, newestFirst, readGlobalPages } from './mcp/memory-global-store'
import { resolveMemoryLocation } from './mcp/memory-store'
import { MemoryNotFollowedError } from './mcp/memory-folder-link'
import { sanitizeQuoted } from './mcp/secret-patterns'
import {
  flagsForRead,
  pendingHandoffWrite,
  readBranchSnapshot,
  readLocalSnapshot
} from './memory-handoff'
import { isSafeSessionId } from './session-records'
import { getUserProjectHandoffInjection } from './user-projects'

/*
 * Every wait ends a set time after the start asked, not a set time after it began: one after another
 * they would add up past the bridge's budget, and a page that was ready would be lost.
 */
/** A handoff write already running is waited for until this long after the start asked. */
const PENDING_UNTIL_MS = 600
/** The longest wait for the session index before reading the transcript directory instead, */
const SESSIONS_WAIT_MS = 150
/** which never ends later than this after the start asked. */
const SESSIONS_UNTIL_MS = 750
/** The session that wrote a page writes a little more while it ends; that is not newer work. */
const OWN_TAIL_MS = 60_000
/** What another session was last asked is read until this long after the start asked. */
const ASKED_UNTIL_MS = 600
/** In a repository with no handoff, a session active this recently is still named. */
const LONE_MS = 24 * 60 * 60_000
/** What is read at each end of a transcript. */
const TRANSCRIPT_CHUNK = 64 * 1024
/**
 * An end with no typed prompt is read further, in growing reads up to this size. A compaction alone
 * appends more than {@link TRANSCRIPT_CHUNK}, so the latest prompt is usually megabytes back.
 */
const SEARCH_CHUNK_MAX = 4 * 1024 * 1024
/** Reading further stops this long after the start asked, well inside the bridge's own budget, */
const SEARCH_UNTIL_MS = 800
/** and never sooner than this after the reading began. */
const SEARCH_MIN_MS = 100
/** Rows of the record kept per memory. */
export const INJECTIONS_KEPT = 20

const SOURCES = new Set(['startup', 'clear', 'compact', 'resume', 'fork'])
/** The sources the recap hook matches, and the only ones `brief` and `global` answer. */
const BOOT_SOURCES = new Set(['startup', 'clear', 'compact'])

export interface InjectionDeps {
  enabled: (folder: string) => Promise<boolean>
  locate: (folder: string) => Promise<{ memoryDir: string; checkout?: string; branch?: string }>
  pendingWrite: (memoryDir: string) => Promise<void> | undefined
  snapshot: (memoryDir: string, branchKey: string) => string | undefined
  /** The sessions of the folder's repository, from what the main process holds. */
  sessions: (folder: string) => Promise<RepoSession[]>
  /** The titles of the global memory as one block, or nothing to say. */
  globalBlock: () => Promise<string>
  now: () => number
  /** S-2: what an agent-started session is given. */
  brief: typeof agentBrief
  /** S-4: whether the global hook may answer, and the one claim of a start. */
  globalAllowed: typeof globalStartAllowed
  claim: (sessionId: string, source: string, kind: StartKind) => Promise<boolean>
  /** The page the global role gives: a snapshot under `userData`, never a file of the repo. */
  localPage: (memoryDir: string, branch?: string) => Promise<string | undefined>
  /** S-6 and S-5. */
  compactRecap: typeof compactRecap
  unendedRecap: typeof unendedRecap
}

/** With the folder it was in, which its transcript is found from. */
export type RepoSession = NewerSession & { folder?: string }

export interface InjectionRecord {
  at: string
  sessionId: string
  source: string
  chars: number
  /** The branch of the page given. */
  branch?: string
  /** The page was the branch's own snapshot, not `hot.md`. */
  snapshot: boolean
  /** The size of the prompts block; its text is never stored. */
  promptChars: number
}

export interface BootAnswer {
  context: string
  /** Records the injection; called once the context has really been answered. */
  delivered: () => void
}

/** What Harnu knows about a start that the hook body does not say. */
export interface StartOrigin {
  /** The session a fork copied, from the fork's own hook URL. */
  forkOf?: string
  /** Who is starting, from the hook URL; absent = `inject`. */
  role?: SessionStartRole
}

export type SessionStartAnswerer = (
  body: Record<string, unknown>,
  from?: StartOrigin
) => Promise<BootAnswer | null>

/** The plain text the recap hook prints; empty for nothing. */
export type RecapAnswerer = (body: Record<string, unknown>, from?: StartOrigin) => Promise<string>

// ---- The record -------------------------------------------------------------

const recordFile = (): string => path.join(app.getPath('userData'), 'handoff-injections.json')

let writes: Promise<void> = Promise.resolve()

/** The record writes asked for so far. */
export function injectionsSettled(): Promise<void> {
  return writes
}

async function readRecords(): Promise<Record<string, InjectionRecord[]>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(recordFile(), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, InjectionRecord[]>)
      : {}
  } catch {
    return {}
  }
}

function record(memoryDir: string, row: InjectionRecord): void {
  writes = writes
    .then(async () => {
      const all = await readRecords()
      const key = path.resolve(memoryDir)
      all[key] = [...(Array.isArray(all[key]) ? all[key] : []), row].slice(-INJECTIONS_KEPT)
      await fs.mkdir(path.dirname(recordFile()), { recursive: true })
      await atomicWriteFile(recordFile(), `${JSON.stringify(all)}\n`, 0o600)
    })
    .catch((err) => console.warn('[memory:handoff] injection not recorded', err))
}

/** The newest injection of a memory, or null. */
export async function lastInjection(memoryDir: string): Promise<InjectionRecord | null> {
  await writes
  return (await readRecords())[path.resolve(memoryDir)]?.at(-1) ?? null
}

// ---- Reads ------------------------------------------------------------------

const isMissing = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** `work`, or `fallback` when it takes longer than `ms`. A failure is `fallback` too. */
async function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** `length` bytes of a file from `from`. */
async function readBytes(file: fs.FileHandle, from: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await file.read(buffer, 0, length, from)
  return buffer.subarray(0, bytesRead)
}

/** `length` bytes of a file from `from`, as text. */
async function readChunk(file: fs.FileHandle, from: number, length: number): Promise<string> {
  return (await readBytes(file, from, length)).toString('utf8')
}

/** The transcript's first and last {@link TRANSCRIPT_CHUNK} bytes; one string when it is short. */
async function transcriptEnds(
  transcript: string
): Promise<{ head: string; tail: string; whole: boolean }> {
  const file = await fs.open(transcript, 'r')
  try {
    const { size } = await file.stat()
    if (size <= 2 * TRANSCRIPT_CHUNK) {
      const all = await readChunk(file, 0, size)
      return { head: all, tail: all, whole: true }
    }
    return {
      head: await readChunk(file, 0, TRANSCRIPT_CHUNK),
      tail: await readChunk(file, size - TRANSCRIPT_CHUNK, TRANSCRIPT_CHUNK),
      whole: false
    }
  } finally {
    await file.close()
  }
}

/** The time of the transcript's last dated line; null when there is no transcript or no date. */
async function lastLineTime(transcript: string): Promise<string | null> {
  let tail: string
  try {
    tail = (await transcriptEnds(transcript)).tail
  } catch (err) {
    if (isMissing(err)) return null
    throw err
  }
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const { timestamp } = JSON.parse(lines[i]) as { timestamp?: unknown }
      if (typeof timestamp === 'string') return timestamp
    } catch {
      // A cut or empty line.
    }
  }
  return null
}

/**
 * The typed prompts of the first stretch of whole lines that holds any, reading from `from` towards
 * `to` (forwards or backwards), and the offset the last whole line read stops at. `exhausted` means
 * the whole range was read and holds none.
 */
async function searchPrompts(
  file: fs.FileHandle,
  from: number,
  to: number,
  deadline: number
): Promise<{ prompts: string[]; stop: number; exhausted: boolean }> {
  const forwards = from < to
  let at = from
  let size = TRANSCRIPT_CHUNK
  // The pieces, in file order, of a line no read has held whole yet.
  let cut: Buffer[] = []
  for (;;) {
    const length = Math.min(size, Math.abs(to - at))
    const read = await readBytes(file, forwards ? at : at - length, length)
    at += forwards ? length : -length
    const last = at === to
    const edge = last ? -1 : forwards ? read.lastIndexOf(10) : read.indexOf(10)
    if (!last && edge === -1) cut = forwards ? [...cut, read] : [read, ...cut]
    else {
      const whole = last ? read : forwards ? read.subarray(0, edge + 1) : read.subarray(edge + 1)
      const rest = last
        ? read.subarray(0, 0)
        : forwards
          ? read.subarray(edge + 1)
          : read.subarray(0, edge + 1)
      const lines = Buffer.concat(forwards ? [...cut, whole] : [whole, ...cut])
      cut = [rest]
      const prompts = lines.includes('"human"') ? typedPrompts(lines.toString('utf8')) : []
      const stop = forwards ? at - rest.length : at + rest.length
      if (prompts.length > 0 || last) return { prompts, stop, exhausted: prompts.length === 0 }
    }
    if (Date.now() >= deadline) return { prompts: [], stop: at, exhausted: false }
    size = Math.min(size * 2, SEARCH_CHUNK_MAX)
  }
}

/** The first and the latest prompts of a transcript; undefined when it cannot be read. */
async function promptsOf(
  transcript: string,
  deadline: number
): Promise<SessionPrompts | undefined> {
  try {
    const file = await fs.open(transcript, 'r')
    try {
      const { size } = await file.stat()
      if (size <= 2 * TRANSCRIPT_CHUNK) {
        const all = typedPrompts(await readChunk(file, 0, size))
        return { head: all, tail: all, whole: true }
      }
      const first = await searchPrompts(file, 0, size, deadline)
      const latest = await searchPrompts(file, size, first.stop, deadline)
      // Nothing typed after the first stretch: it holds the latest prompts too.
      if (latest.exhausted) return { head: first.prompts, tail: first.prompts, whole: true }
      return { head: first.prompts, tail: latest.prompts, whole: false }
    } finally {
      await file.close()
    }
  } catch {
    return undefined
  }
}

/** The transcripts beside this session's own, by their file times. */
async function siblingTranscripts(transcript: string): Promise<RepoSession[]> {
  const dir = path.dirname(transcript)
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
  return Promise.all(
    names.map(async (name) => ({
      id: name.slice(0, -'.jsonl'.length),
      at: (await fs.stat(path.join(dir, name))).mtime.toISOString()
    }))
  )
}

/**
 * The sessions the fleet model holds for the folder's repository: every folder of that repository
 * or, outside a checkout, the folder at that very path. A folder is never picked for holding the
 * starting one, since it may be another project's.
 */
async function fleetSessions(folder: string): Promise<RepoSession[]> {
  const { scanFolders } = await import('./claude-reader')
  const [folders, { repoId }] = await Promise.all([scanFolders(), probeGitMeta(folder)])
  const at = path.resolve(folder)
  const repo = folders.filter((f) => (repoId ? f.repoId === repoId : path.resolve(f.path) === at))
  return repo.flatMap((f) =>
    f.sessions.map((s) => ({
      id: s.sessionId,
      at: s.modified,
      folder: f.path,
      ...(s.gitBranch ? { branch: sanitizeQuoted(s.gitBranch) } : {})
    }))
  )
}

/** The session that wrote a page, from its front matter. */
const writerOf = (page: string): string | undefined => /^session: (\S+)$/m.exec(page)?.[1]

/** The newest session active after the page was written, other than the one starting. */
function newerThan(
  sessions: RepoSession[],
  generated: string,
  page: string,
  starting: string
): RepoSession | undefined {
  const writer = writerOf(page)
  const since = Date.parse(generated)
  return sessions
    .filter(
      (s) => s.id !== starting && Date.parse(s.at) > since + (s.id === writer ? OWN_TAIL_MS : 0)
    )
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
}

// ---- What another session was asked (S-7) -----------------------------------

/**
 * `session` with what it was last asked, when that may be told and is read in time. A fork already
 * holds what the conversation it copied was asked.
 */
async function withAsked(
  session: RepoSession,
  { cwd, asked, forkOf }: Start
): Promise<NewerSession> {
  if (session.id === forkOf) return session
  const until = asked + ASKED_UNTIL_MS
  const said = await within(
    lastAsked(session.folder ?? cwd, session.id, until),
    Math.max(0, until - Date.now()),
    ''
  )
  return said ? { ...session, asked: said } : session
}

/**
 * The one line of a start with no handoff: the newest session of the operator's own active in the
 * last day, or nothing.
 */
async function loneLine(deps: InjectionDeps, start: Start): Promise<string> {
  const { cwd, sessionId, forkOf } = start
  const since = deps.now() - LONE_MS
  const recent = (await within(deps.sessions(cwd), SESSIONS_WAIT_MS, []))
    .filter((s) => s.id !== sessionId && s.id !== forkOf && Date.parse(s.at) > since)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  for (const session of recent) {
    if (!(await ownSession(session.id))) continue
    const at = Date.parse(session.at)
    if (!(await mayTell(cwd, at)) || !(await mayTell(session.folder ?? cwd, at))) return ''
    return renderLoneSession(await withAsked(session, start))
  }
  return ''
}

// ---- The answer -------------------------------------------------------------

const readGlobalBlock = async (): Promise<string> =>
  buildGlobalHandoffBlock(newestFirst(await readGlobalPages(globalRoot())))

const defaults: InjectionDeps = {
  enabled: getUserProjectHandoffInjection,
  locate: resolveMemoryLocation,
  pendingWrite: pendingHandoffWrite,
  snapshot: readBranchSnapshot,
  sessions: fleetSessions,
  globalBlock: readGlobalBlock,
  now: Date.now,
  brief: agentBrief,
  globalAllowed: globalStartAllowed,
  claim: claimStart,
  localPage: readLocalSnapshot,
  compactRecap,
  unendedRecap
}

/** What one start asked, as the answerer read it off the hook body. */
interface Start {
  source: string
  cwd: string
  sessionId: string
  transcript: string
  forkOf?: string
  /** When the start asked, the zero every wait is measured from. */
  asked: number
  /** Give the branch's local snapshot and nothing of the repo's own `hot.md`. */
  local?: boolean
}

/** What a start is given; `page` is what the record says of the handoff, when it holds one. */
interface Given {
  context: string
  memoryDir: string
  page?: Pick<InjectionRecord, 'branch' | 'snapshot' | 'promptChars'>
}

/** The handoff a start is given, the line that stands for none, or null for nothing. */
async function handoffFor(deps: InjectionDeps, start: Start): Promise<Given | null> {
  const { source, cwd, sessionId, transcript, forkOf, asked, local } = start
  // A closed memory gives a session nothing of the project, and the session still starts.
  const loc = await deps.locate(cwd).catch((err: unknown) => {
    if (err instanceof MemoryNotFollowedError) return null
    throw err
  })
  if (!loc) return null
  const writing = local ? undefined : deps.pendingWrite(loc.memoryDir)
  if (writing) await within(writing, Math.max(0, asked + PENDING_UNTIL_MS - Date.now()), undefined)

  const hotFile = path.join(loc.memoryDir, 'hot.md')
  let hot: string | undefined
  try {
    if (!local) hot = (await fs.readFile(hotFile, 'utf8')).replace(/^\uFEFF/, '')
  } catch (err) {
    if (!isMissing(err)) throw err
  }
  const snapshot = local
    ? await deps.localPage(loc.memoryDir, loc.branch)
    : loc.branch
      ? deps.snapshot(loc.memoryDir, branchKeyOf(loc.branch))
      : undefined
  const picked = pickBootPage({ hot, snapshot })
  if (!picked) {
    // A terminal session is served only from a handoff of this machine (D-5).
    if (local || (source !== 'startup' && source !== 'clear')) return null
    const alone = await loneLine(deps, start).catch(() => '')
    return alone ? { context: alone, memoryDir: loc.memoryDir } : null
  }

  // A page from before the handoff carries no time of its own: the file's stands in.
  const derived = handoffGenerated(picked.page)
  const modified = derived ? undefined : (await fs.stat(hotFile)).mtime.toISOString()
  const generated = derived ?? modified!

  // A resumed or forked conversation already holds whatever was written before its last line.
  if (source === 'resume' || source === 'fork') {
    // The conversation this one carries: its own, or the one a fork copied. A fork's own file is
    // not written yet when it starts, so the source's stands for it.
    const held = source === 'fork' && forkOf ? forkOf : sessionId
    const file =
      held === sessionId || !transcript
        ? transcript
        : path.join(path.dirname(transcript), `${held}.jsonl`)
    const last = file ? await lastLineTime(file) : null
    // Its own page says nothing it does not hold, however late the page was written.
    if (last && (writerOf(picked.page) === held || !(Date.parse(generated) > Date.parse(last))))
      return null
  }

  const sessionsWait = Math.max(
    0,
    Math.min(SESSIONS_WAIT_MS, asked + SESSIONS_UNTIL_MS - Date.now())
  )
  // Asked only for a page with decision lines, and beside the sessions, so it adds no wait to theirs.
  const flags =
    loc.checkout && hasDecisionRows(picked.page)
      ? flagsForRead(loc.memoryDir, loc.checkout, { waitMs: sessionsWait })
      : []
  const sessions = await within(deps.sessions(cwd), sessionsWait, null)
  const others =
    sessions ?? (transcript ? await siblingTranscripts(transcript).catch(() => []) : [])
  const other = newerThan(others, generated, picked.page, sessionId)
  // A terminal session, served from a local snapshot, is told the line without the text.
  const session = other && (local ? other : await withAsked(other, start))

  const context = renderBootBlock({
    sessionId,
    source,
    cwd,
    // "You are on" is for a page that may be of another branch: `hot.md`, or the newest local one.
    ...((local || !picked.fromSnapshot) && loc.branch
      ? { branch: sanitizeQuoted(loc.branch) }
      : {}),
    hot: picked.page,
    today: localDate(deps.now()),
    checks: checkMarks(await flags),
    modified,
    newer: picked.newer,
    session,
    ...(source === 'compact' && transcript
      ? {
          prompts: await promptsOf(
            transcript,
            Math.max(Date.now() + SEARCH_MIN_MS, asked + SEARCH_UNTIL_MS)
          )
        }
      : {})
  })
  if (!context) return null

  const branch = pageBranch(picked.page)
  const fence = '</harnu-handoff>'
  const promptChars = context.slice(context.lastIndexOf(fence) + fence.length).trim().length
  return {
    context,
    memoryDir: loc.memoryDir,
    page: { ...(branch ? { branch } : {}), snapshot: picked.fromSnapshot, promptChars }
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A given handoff as an answer, recorded once it has really been answered. */
function handoffAnswer(
  deps: InjectionDeps,
  given: Given,
  { sessionId, source }: Start,
  context: string = given.context
): BootAnswer {
  return {
    context,
    delivered: () => {
      // The record is of the handoff, which a lone line about a session is not.
      if (!given.page) return
      record(given.memoryDir, {
        at: new Date(deps.now()).toISOString(),
        sessionId,
        source,
        chars: context.length,
        ...given.page
      })
    }
  }
}

/**
 * The answerer of the boot hook. Null means the session is given nothing: the role is `agent`, the
 * switch is off, or there is nothing to say. `inject` is the operator's own session (the handoff and
 * the global titles), `brief` an agent's (its brief only) and `global` a session Harnu did not
 * launch (the handoff from a local snapshot, once the claim is taken).
 */
export function createSessionStartInjection(
  over: Partial<InjectionDeps> = {}
): SessionStartAnswerer {
  const deps = { ...defaults, ...over }
  return async (body, from) => {
    const role = from?.role ?? 'inject'
    const source = text(body.source)
    const cwd = text(body.cwd)
    const asked = Date.now()
    const sessionId = text(body.session_id)
    const transcript = text(body.transcript_path)
    const sources = role === 'inject' ? SOURCES : BOOT_SOURCES
    if (role === 'agent' || !sources.has(source) || !cwd) return null
    if (role !== 'inject' && !isSafeSessionId(sessionId)) return null
    if (!(await deps.enabled(cwd))) return null
    const start = { source, cwd, sessionId, transcript, forkOf: from?.forkOf, asked }

    if (role === 'brief') {
      const context = await deps.brief({ cwd, sessionId })
      return context ? { context, delivered: () => {} } : null
    }
    if (role === 'global') {
      if (!(await deps.globalAllowed({ cwd, sessionId }))) return null
      const local = await handoffFor(deps, { ...start, local: true })
      // Claimed last, and only by an instance that has something to give.
      if (!local || !(await deps.claim(sessionId, source, 'boot'))) return null
      return handoffAnswer(deps, local, start)
    }

    // Read beside the handoff and waited for no longer than the start's own reads, so a slow or
    // broken global memory holds nothing back. A resumed or forked conversation was told already.
    const block =
      source === 'resume' || source === 'fork'
        ? ''
        : within(deps.globalBlock(), Math.max(0, asked + SESSIONS_UNTIL_MS - Date.now()), '')
    const handoff = await handoffFor(deps, start)
    const global = await block
    // Not recorded: the record is of the handoff, which this start was not given.
    if (!handoff) return global ? { context: global, delivered: () => {} } : null

    const context = global ? `${handoff.context}${GLOBAL_BLOCK_JOINER}${global}` : handoff.context
    return handoffAnswer(deps, handoff, start, context)
  }
}

/**
 * The answerer of the recap hook: after a compaction the recap of this conversation, and at any
 * other start of the operator's own the recap of one that never ended.
 */
export function createRecapInjection(over: Partial<InjectionDeps> = {}): RecapAnswerer {
  const deps = { ...defaults, ...over }
  return async (body, from) => {
    const role = from?.role ?? 'inject'
    const source = text(body.source)
    const cwd = text(body.cwd)
    const sessionId = text(body.session_id)
    if (role === 'agent' || !BOOT_SOURCES.has(source) || !cwd) return ''
    if (!isSafeSessionId(sessionId) || !(await deps.enabled(cwd))) return ''
    const at = { cwd, sessionId }
    if (role === 'global' && !(await deps.globalAllowed(at))) return ''
    let recap = ''
    if (source === 'compact') recap = await deps.compactRecap(at)
    else if (role !== 'brief') recap = await deps.unendedRecap(at)
    if (recap && role === 'global' && !(await deps.claim(sessionId, source, 'recap'))) return ''
    return recap
  }
}
