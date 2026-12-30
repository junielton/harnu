import { app, ipcMain, type BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import {
  installHooks,
  uninstallHooks,
  pruneHooks,
  removeOwnHooksSync,
  harnuPorts
} from './hook-installer'
import { readClaudeSettings, claudeSettingsPath } from './claude-settings'
import {
  constantTimeEqual,
  hostnameOfAuthority,
  isLoopbackHostname,
  isAllowedOrigin
} from './mcp/http-guard'
import { classifyFailure, type FailureReason } from './hook-state'
import { markSessionLive } from './claude-reader'
import {
  buildHookSettingsBlobJson,
  RUN_TOOL_TAG,
  type HookSettingsBlobOptions
} from './hook-settings-blob'
import {
  getTaskState,
  ingest,
  type BridgeEvent as HubBridgeEvent,
  type HookPayload
} from './detect/task-state-hub'
import { DOC_READER_ROUTE, answerDocReadHook, minLinesFromRoute } from './doc-reader/hook'
import type { RecapAnswerer, SessionStartAnswerer, StartOrigin } from './handoff-injection'
import type { SessionStartRole } from './hook-settings-blob'
import {
  isSafeSessionId,
  noteRecordedStart,
  noteSessionContinued,
  noteSessionEnded,
  noteSessionResumed,
  noteSessionStarted,
  transcriptOf
} from './session-records'
import { isBareSessionUuid } from '../shared/session-id'

// The public surface moved to the hub; re-exported so no importer changes (ARB-5).
export {
  addTaskEventObserver,
  getTaskStates,
  pruneTaskState,
  type HookTaskEvent,
  type HookPayload
} from './detect/task-state-hub'

/** Missions v4 S-16b: the path prefix of the summary route, `/mission/<token>/summary`. */
const MISSION_ROUTE = 'mission'

/**
 * Hook Bridge (session-state real-state spec §4.1). A loopback HTTP server in
 * main that receives Claude Code's hook POSTs and forwards them to the renderer
 * as `claude:hook` events. The observation route answers `200 {}`. The doc-reader
 * gate and mission summary are served on their own routes.
 *
 * `startHookServer` is the testable core (unit-tested with real localhost POSTs);
 * `registerHookBridge` is the imperative shell that wires it to the window, the
 * installer, and the opt-out preference.
 */

/**
 * The event as the hook server emits it: no `source` yet. `handleBridgeEvent` stamps
 * `source: 'hook'` and hands it to the task-state hub (T389 P1W4 §7.4).
 */
export type BridgeEvent = Omit<HubBridgeEvent, 'source'> & { source?: HubBridgeEvent['source'] }

interface StartedServer {
  port: number
  close: () => Promise<void>
}

/** The roles a `SessionStart` hook may be answered for; any other tag is `agent`, given nothing. */
const ANSWERED_ROLES = new Set<string>(['inject', 'brief', 'global'])
const roleOf = (tag: string): SessionStartRole =>
  ANSWERED_ROLES.has(tag) ? (tag as SessionStartRole) : 'agent'
/** The whole of an injection, reads and waits included; past it the session gets nothing. */
export const SESSION_START_BUDGET_MS = 1_000

/**
 * The hook body with the transcript Harnu finds from its session id and folder. A path the body names
 * is never read.
 */
async function withTranscript(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { session_id: id, cwd } = body
  const found =
    typeof id === 'string' && typeof cwd === 'string' && cwd ? await transcriptOf(cwd, id) : ''
  return { ...body, transcript_path: found ?? '' }
}

/** `work`, or `fallback` once it has taken {@link SESSION_START_BUDGET_MS}. */
async function inBudget<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), SESSION_START_BUDGET_MS)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** The conversation each spawn's process has on screen, as its own starts report it. */
const onScreen = new Map<string, string>()

/**
 * What the hooks of a `SessionStart` say about the session's life (`session-records.ts`). `hookSid`
 * is the session the spawn was for: a new id after `/clear` (or a `/branch` inside the pane) carries
 * it on. A `/clear` is the pane's; a branch also copies the conversation on screen. A terminal's own
 * start (`global`) is the operator's; no other start names an origin, which the spawn has stored
 * already.
 */
function noteStart(body: Record<string, unknown>, tag: string, hookSid: string | undefined): void {
  const id = typeof body.session_id === 'string' ? body.session_id : ''
  if (!isSafeSessionId(id)) return
  const pane = hookSid !== undefined && isBareSessionUuid(hookSid) ? hookSid : undefined
  const from = pane === undefined ? undefined : (onScreen.get(pane) ?? pane)
  if (pane !== undefined) onScreen.set(pane, id)
  const moved = body.source === 'clear' || body.source === 'fork'
  if (pane !== undefined && moved && id !== pane && id !== from)
    void noteSessionContinued(
      id,
      pane,
      tag === 'inject' ? 'yours' : 'spawned',
      body.source === 'fork' ? from : pane
    )
  else if (tag !== 'global') void noteRecordedStart(id, body.source === 'resume')
  else if (body.source === 'startup' || body.source === 'clear')
    void noteSessionStarted(id, 'yours')
  // A conversation that already existed: unknown stays unknown once records were lost.
  else void noteSessionResumed(id, 'yours')
}

/** Answer a starting session with its context, or `{}`. It never answers anything but 200. */
async function answerSessionStart(
  answerer: SessionStartAnswerer,
  body: Record<string, unknown>,
  from: StartOrigin,
  respond: (code: number, body?: string) => void
): Promise<void> {
  try {
    const answer = await inBudget(
      withTranscript(body).then((found) => answerer(found, from)),
      null
    )
    if (!answer) return respond(200)
    respond(
      200,
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: answer.context }
      })
    )
    answer.delivered()
  } catch (err) {
    console.warn('[memory:handoff] injection failed (answering empty):', err)
    respond(200)
  }
}

/** The recap hook's answer: plain text, empty for nothing and for a failure. */
async function answerRecap(
  answerer: RecapAnswerer | undefined,
  body: Record<string, unknown>,
  role: SessionStartRole
): Promise<string> {
  if (!answerer || role === 'agent') return ''
  try {
    return await inBudget(
      withTranscript(body).then((found) => answerer(found, { role })),
      ''
    )
  } catch (err) {
    console.warn('[memory:recap] failed (answering empty):', err)
    return ''
  }
}

/** Both hook installs post a compaction; posts this close together are one edge. */
const COMPACT_REPEAT_MS = 5_000

/**
 * Whether this `PreCompact` repeats one just seen. Each one the observers get writes the memory
 * handoff at once, so the second install's copy stops here.
 */
function isRepeatedCompact(seen: Map<string, number>, key: string): boolean {
  const now = Date.now()
  for (const [other, at] of seen) if (now - at >= COMPACT_REPEAT_MS) seen.delete(other)
  if (seen.has(key)) return true
  seen.set(key, now)
  return false
}

/**
 * Bind an `http` server to an ephemeral loopback port. On every
 * `POST /hook/<token>/<event>/<tag>` it validates the token, derives the
 * semantic matcher (URL tag, else the body's `reason`/`source`), reads
 * `session_id` from the body, fires `onEvent`, and answers `200 {}`. A `SessionStart`
 * tagged with an answered role may answer context (the boot hook), and `/Recap/<role>` answers
 * plain text (the recap hook); neither gets anything under any other tag.
 */
export function startHookServer(
  onEvent: (ev: BridgeEvent) => void,
  token: string,
  opts: {
    /**
     * T2: the answer to a doc-reader gate hook (`POST /docread/<token>/<minLines>`), a
     * `PreToolUse` output JSON. Absent = the route answers `{}` (allow).
     */
    docRead?: (minLines: number, body: Record<string, unknown>) => Promise<string>
    /**
     * Missions v4 S-16b: the answer to the summary hook (`POST /mission/<token>/summary`), the text the
     * hook prints after a compaction. Plain text. Absent, or a throw = the route prints nothing.
     */
    missionSummary?: (body: Record<string, unknown>) => Promise<string>
    /**
     * Memory U2: what a `SessionStart` of an answered role is given as context. Absent, null, a throw
     * or more than {@link SESSION_START_BUDGET_MS} = the route answers `{}`.
     */
    sessionStart?: SessionStartAnswerer
    /** Memory chapter 6: what `/Recap/<role>` prints, under the same limit. */
    recap?: RecapAnswerer
  } = {}
): Promise<StartedServer> {
  const compacted = new Map<string, number>()
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const respond = (code: number, body = '{}'): void => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(body)
      }
      const parts = (req.url ?? '').split('/').filter(Boolean) // ['hook', token, event, tag, forkOf?, sid?]
      // Missions v4 S-38: the steward is gone, but a session started before the upgrade may still run
      // the hooks it installed. They are answered with nothing (no steward route is served any more).
      const isRetiredRoute = parts[0] === 'steward' // ['steward', token, route]
      const isDocRead = parts[0] === DOC_READER_ROUTE // ['docread', token, minLines]
      const isMission = parts[0] === MISSION_ROUTE // ['mission', token, 'summary']
      if (
        req.method !== 'POST' ||
        (parts[0] !== 'hook' && !isRetiredRoute && !isDocRead && !isMission)
      )
        return respond(404)
      // http-guard parity (lesson 004): DNS-rebind guard on Host + Origin, and a
      // constant-time token compare (no early-exit timing side-channel). The
      // token is a per-boot 122-bit randomUUID in the path, so this is
      // defense-in-depth over an already-ephemeral loopback secret.
      const host = typeof req.headers.host === 'string' ? req.headers.host : undefined
      if (host === undefined || !isLoopbackHostname(hostnameOfAuthority(host))) return respond(403)
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
      if (origin !== undefined && !isAllowedOrigin(origin)) return respond(403)
      if (!constantTimeEqual(parts[1] ?? '', token)) return respond(403)

      if (isDocRead) {
        // T2: the doc-reader read gate. Fail-open in everything: a bad body, a throwing
        // handler or no handler at all answers `{}`, which lets the tool call through.
        const minLines = minLinesFromRoute(parts[2])
        let rawBody = ''
        req.on('data', (c) => {
          rawBody += c
          if (rawBody.length > 1 << 20) req.destroy()
        })
        req.on('end', async () => {
          let out = '{}'
          try {
            const parsed = JSON.parse(rawBody || '{}')
            if (parsed && typeof parsed === 'object' && opts.docRead)
              out = await opts.docRead(minLines, parsed as Record<string, unknown>)
          } catch (err) {
            console.warn('[doc-reader] gate failed (allowing):', err)
            out = '{}'
          }
          respond(200, out)
        })
        req.on('error', () => respond(400))
        return
      }

      if (isMission) {
        // S-16b: the mission summary a `SessionStart` (compact) command hook fetches. Fails soft in
        // everything: a bad body, a throwing handler or no handler prints nothing.
        if (parts[2] !== 'summary' || parts.length !== 3) return respond(404)
        let rawBody = ''
        req.on('data', (c) => {
          rawBody += c
          if (rawBody.length > 1 << 20) req.destroy()
        })
        req.on('end', async () => {
          let payload: Record<string, unknown> = {}
          try {
            const parsed = JSON.parse(rawBody || '{}')
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
              payload = parsed as Record<string, unknown>
          } catch {
            payload = {}
          }
          let text = ''
          try {
            text = (await opts.missionSummary?.(payload)) ?? ''
          } catch (err) {
            console.warn('[mission] summary route failed (answering empty):', err)
          }
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(text)
        })
        req.on('error', () => respond(400))
        return
      }

      if (isRetiredRoute) {
        req.resume()
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('')
        return
      }

      const event = parts[2] ?? ''
      const tag = parts[3] ?? '_'
      let raw = ''
      req.on('data', (c) => {
        raw += c
        if (raw.length > 1 << 20) req.destroy()
      })
      req.on('end', () => {
        let body: Record<string, unknown> = {}
        try {
          const parsed = JSON.parse(raw || '{}')
          if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
        } catch {
          body = {}
        }

        // The recap hook asks for text and is no event of the fleet's.
        if (event === 'Recap') {
          void answerRecap(opts.recap, body, roleOf(tag)).then((text) => {
            res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
            res.end(text)
          })
          return
        }
        const sessionId = String(body.session_id ?? body.sessionId ?? '')
        const repeated =
          event === 'PreCompact' &&
          sessionId !== '' &&
          isRepeatedCompact(compacted, `${sessionId}:${String(body.agent_id ?? '')}`)
        if (repeated) return respond(200)
        // T5: the `gh pr create` fast path. Answered at once and kept out of the fleet fold
        // (a PostToolUse is not a state change); the card move runs after the answer.
        if (event === 'PostToolUse' && tag === 'pr_create') {
          respond(200, '{}')
          if (sessionId && prCreateHandler) void prCreateHandler(body).catch(() => {})
          return
        }
        // T90 (A-1): a run session's tool hooks feed the run ledger. Answered `{}` at once (a
        // `PreToolUse` here never decides) and kept out of the fleet fold, like the PR fast path.
        if (tag === RUN_TOOL_TAG) {
          respond(200, '{}')
          if (sessionId && runToolHandler) void runToolHandler(event, body).catch(() => {})
          return
        }
        // A `SessionStart` tag is the spawn's role, never the matcher: that is the body's `source`.
        const isStart = event === 'SessionStart'
        let matcher: string | undefined = !isStart && tag && tag !== '_' ? tag : undefined
        if (!matcher) {
          if (event === 'SessionEnd' && typeof body.reason === 'string') matcher = body.reason
          else if (event === 'SessionStart' && typeof body.source === 'string')
            matcher = body.source
        }
        // StopFailure carries WHY it stopped — classify it (and its reset) for the
        // badge. Cheap + scoped to StopFailure so other events pay nothing.
        let failureReason: FailureReason | undefined
        let resetsAt: number | undefined // epoch-ms
        if (event === 'StopFailure') {
          failureReason = classifyFailure(body.error_type)
          const r = body.resets_at
          if (typeof r === 'number') resetsAt = r
          else if (typeof r === 'string') {
            const t = Date.parse(r)
            if (Number.isFinite(t)) resetsAt = t
          }
        }
        // `agent_id` marks a subagent's own tool call; the main thread never sends one.
        const agentId =
          typeof body.agent_id === 'string' && body.agent_id !== '' ? body.agent_id : undefined
        const str = (v: unknown): string | undefined =>
          typeof v === 'string' && v !== '' ? v : undefined
        const payload: HookPayload = {
          ...(str(body.transcript_path) !== undefined
            ? { transcriptPath: str(body.transcript_path) }
            : {}),
          ...(str(body.cwd) !== undefined ? { cwd: str(body.cwd) } : {}),
          ...(str(body.prompt) !== undefined ? { prompt: str(body.prompt) } : {}),
          ...(str(body.last_assistant_message) !== undefined
            ? { lastAssistantMessage: str(body.last_assistant_message) }
            : {})
        }
        // A hook event proves the session is live (spec 2026-12-01-fast-cold-boot AC-7).
        if (sessionId && event) markSessionLive(sessionId)
        if (sessionId && event)
          onEvent({
            sessionId,
            event,
            matcher,
            ts: Date.now(),
            failureReason,
            resetsAt,
            ...(agentId !== undefined ? { agentId } : {}),
            ...(Object.keys(payload).length > 0 ? { payload } : {})
          })
        if (event === 'SessionEnd' && sessionId) void noteSessionEnded(sessionId)
        if (!isStart) return respond(200)
        noteStart(body, tag, parts[5])
        // The start is recorded above whatever happens to the injection below.
        const role = roleOf(tag)
        if (role === 'agent' || !opts.sessionStart) return respond(200)
        const forkOf = parts[4] && isBareSessionUuid(parts[4]) ? parts[4] : undefined
        // Absent means `inject`, the answerer's own default.
        const from = { forkOf, ...(role === 'inject' ? {} : { role }) }
        void answerSessionStart(opts.sessionStart, body, from, respond)
      })
      req.on('error', () => respond(400))
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ port, close: () => new Promise<void>((r) => server.close(() => r())) })
    })
  })
}

// ---- Imperative shell: wiring to the window, installer, and opt-out pref ----

let serverClose: (() => Promise<void>) | null = null
let currentPort = 0
let currentToken = ''
function prefsPath(): string {
  return join(app.getPath('userData'), 'hook-prefs.json')
}

/**
 * Persisted hook opt-outs (both default ON):
 *  - `enabled` — the GLOBAL observer install into `~/.claude/settings.json`.
 *  - `injectPerSession` — the T92 per-session `--settings` injection (independent:
 *    a user can keep injection ON while opting out of touching settings.json, or
 *    vice-versa). Read-modify-write preserves the other key on every toggle.
 */
interface HookPrefs {
  enabled?: boolean
  injectPerSession?: boolean
}

async function readPrefs(): Promise<HookPrefs> {
  try {
    const p = JSON.parse(await readFile(prefsPath(), 'utf8'))
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as HookPrefs) : {}
  } catch {
    return {} // no file → first run → every opt-out defaults ON
  }
}

async function writePrefs(patch: HookPrefs): Promise<void> {
  const cur = await readPrefs()
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeFile(prefsPath(), JSON.stringify({ ...cur, ...patch }, null, 2) + '\n', 'utf8')
}

/** Opt-out model: hooks are ON unless the user explicitly disabled them. */
async function readEnabled(): Promise<boolean> {
  return (await readPrefs()).enabled !== false
}

async function writeEnabled(enabled: boolean): Promise<void> {
  await writePrefs({ enabled })
}

/** Opt-out model for the T92 per-session `--settings` injection (default ON). */
async function readInjectEnabled(): Promise<boolean> {
  return (await readPrefs()).injectPerSession !== false
}

async function writeInjectEnabled(enabled: boolean): Promise<void> {
  injectEnabledCache = enabled // update the sync mirror first, then persist
  await writePrefs({ injectPerSession: enabled })
}

/**
 * In-memory mirror of the injection opt-out, so the argv-build step (`pty.ts`)
 * can read it synchronously via {@link hookSettingsBlobJson} without awaiting I/O
 * on the spawn hot path. Hydrated on register; updated on toggle. Defaults ON.
 */
let injectEnabledCache = true

/**
 * The per-session hook `--settings` blob JSON pointing at THIS bridge, or `null`
 * when injection is opted out or the bridge isn't listening yet. Sync (reads the
 * cached opt-out + the live port/token) so it can be a spawn-time provider. The
 * blob carries the bridge token — never log the return value.
 */
export function hookSettingsBlobJson(opts: HookSettingsBlobOptions = {}): string | null {
  if (!injectEnabledCache || !currentPort || !currentToken) return null
  return buildHookSettingsBlobJson(currentPort, currentToken, opts)
}

/**
 * Where a hook points: the live hook bridge's loopback port and its per-boot token — or `null`
 * while the bridge is not listening. Sync, like {@link hookSettingsBlobJson}. The token is a secret:
 * never log the return value.
 */
export function getHookBridgeEndpoint(): { port: number; token: string } | null {
  return currentPort && currentToken ? { port: currentPort, token: currentToken } : null
}

/** True if something is accepting TCP connections on a loopback port. */
function probePort(port: number, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect({ host: '127.0.0.1', port })
    const finish = (alive: boolean): void => {
      sock.destroy()
      resolve(alive)
    }
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => finish(true))
    sock.once('timeout', () => finish(false))
    sock.once('error', () => finish(false))
  })
}

/**
 * Reconcile the global hooks on boot (and on enable): probe every PEER Harnu
 * port and prune the DEAD ones — stale entries from crashed/killed instances
 * stop causing `ECONNREFUSED` in later Claude Code sessions — while keeping LIVE
 * peers (a second instance must not clobber a running one). Install our fresh
 * entry when enabled, else just prune. Best-effort: an unwritable settings.json
 * degrades to the watcher heuristic (spec §5), never fatal.
 */
async function reconcileBootHooks(enabled: boolean): Promise<void> {
  let deadPorts = new Set<number>()
  try {
    const settings = await readClaudeSettings(claudeSettingsPath())
    const peers = harnuPorts(settings).filter((p) => p !== currentPort)
    const probes = await Promise.all(peers.map(async (p) => [p, await probePort(p)] as const))
    deadPorts = new Set(probes.filter(([, alive]) => !alive).map(([p]) => p))
  } catch {
    /* probe failure → empty deadPorts → no peer pruning this boot */
  }
  if (enabled) await installHooks(currentPort, currentToken, { deadPorts })
  else await pruneHooks({ ourToken: currentToken, deadPorts })
}

/**
 * Remove our own hooks on process exit so a clean quit / SIGTERM never leaves a
 * stale entry POSTing to a dead port. The removal is synchronous (exit handlers
 * can't await I/O) and token-scoped (a live peer's hooks are preserved). SIGKILL
 * can't be caught — the next boot's `reconcileBootHooks` prunes that orphan.
 */
let exitCleanupArmed = false
function registerExitCleanup(): void {
  if (exitCleanupArmed) return
  exitCleanupArmed = true
  process.once('exit', () => removeOwnHooksSync(currentToken))
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      removeOwnHooksSync(currentToken) // sync first — gone even if the quit hangs
      app.quit()
    })
  }
}

/**
 * A raw hook POST enters the task-state hub stamped `source: 'hook'`. The fold, the T178 row #8
 * `isHibernated` guard and the fan-out live in `detect/task-state-hub.ts` (T389 P1W4); this stays
 * exported so `registerHookBridge`'s wiring is unit-testable without the HTTP server or a
 * `BrowserWindow`, and so every importer keeps its import.
 */
export function handleBridgeEvent(ev: BridgeEvent, getWindow: () => BrowserWindow | null): void {
  ingest({ ...ev, source: 'hook' }, getWindow)
}

/**
 * Missions v4 S-16b: who answers the summary hook. Set from `index.ts`, so this file imports no mission
 * code. Null = the route prints nothing.
 */
let missionSummaryHandler: ((body: Record<string, unknown>) => Promise<string>) | null = null

export function setMissionSummaryHandler(
  fn: ((body: Record<string, unknown>) => Promise<string>) | null
): void {
  missionSummaryHandler = fn
}

let sessionStartHandler: SessionStartAnswerer | null = null

/** Memory U2: who answers an operator session's `SessionStart`. Set from `index.ts`. */
export function setSessionStartHandler(fn: SessionStartAnswerer | null): void {
  sessionStartHandler = fn
}

let recapHandler: RecapAnswerer | null = null

/** Memory chapter 6: who answers the recap hook; `null` prints nothing. */
export function setRecapHandler(fn: RecapAnswerer | null): void {
  recapHandler = fn
}

let prCreateHandler: ((body: Record<string, unknown>) => Promise<unknown>) | null = null

let runToolHandler: ((event: string, body: Record<string, unknown>) => Promise<unknown>) | null =
  null

/** T90: who handles a run session's tool hook (the run ledger); `null` drops them. */
export function setRunToolHandler(
  fn: ((event: string, body: Record<string, unknown>) => Promise<unknown>) | null
): void {
  runToolHandler = fn
}

/** T5: who handles a `PostToolUse` / `Bash` payload (the roadmap PR watch); `null` drops them. */
export function setPrCreateHandler(
  fn: ((body: Record<string, unknown>) => Promise<unknown>) | null
): void {
  prCreateHandler = fn
}

export async function registerHookBridge(getWindow: () => BrowserWindow | null): Promise<void> {
  currentToken = randomUUID()
  const started = await startHookServer((ev) => handleBridgeEvent(ev, getWindow), currentToken, {
    docRead: (minLines, body) => answerDocReadHook(minLines, body),
    missionSummary: async (body) => (await missionSummaryHandler?.(body)) ?? '',
    sessionStart: async (body, from) => (await sessionStartHandler?.(body, from)) ?? null,
    recap: async (body, from) => (await recapHandler?.(body, from)) ?? ''
  })
  serverClose = started.close
  currentPort = started.port
  // Hydrate the per-session-injection opt-out cache now the port/token are live,
  // so the very first `claude` spawn can read it synchronously (default ON).
  injectEnabledCache = await readInjectEnabled()

  // Reconcile observer hooks on boot: prune dead peers + (un)install ours per the
  // opt-out pref. Self-healing — clears stale ECONNREFUSED-causing orphans.
  try {
    await reconcileBootHooks(await readEnabled())
  } catch (err) {
    console.error('[hook-bridge] reconcile failed (degrading to heuristic):', err)
  }
  registerExitCleanup()

  ipcMain.handle('hooks:status', async () => ({
    enabled: await readEnabled(),
    injectPerSession: await readInjectEnabled(),
    port: currentPort
  }))
  // T92 opt-out for the per-session `--settings` injection (independent of the
  // global install toggle). Updates the sync cache so the next spawn honors it.
  ipcMain.handle('hooks:setInjectEnabled', async (_e, enabled: boolean) => {
    await writeInjectEnabled(enabled === true)
    return { injectPerSession: injectEnabledCache }
  })
  // Half (a) migration resync (T13): let the renderer pull main's current folded
  // state for a uuid, so a synthetic→real migrated row reflects the hooks that
  // fired while it was still keyed synthetic-<uuid> (and thus dropped by onHook).
  ipcMain.handle('hooks:stateFor', (_e, sessionId: string) => getTaskState(sessionId) ?? null)
  ipcMain.handle('hooks:setEnabled', async (_e, enabled: boolean) => {
    await writeEnabled(enabled)
    try {
      if (enabled) await reconcileBootHooks(true)
      else await uninstallHooks({ token: currentToken })
    } catch (err) {
      console.error('[hook-bridge] toggle failed:', err)
    }
    return { enabled }
  })
}

/**
 * Close the bridge server on quit and remove OUR hook entry (token-scoped, sync)
 * so we don't leave a dead-port entry behind — those surface as `UserPromptSubmit
 * hook error / ECONNREFUSED` in every Claude Code session while Harnu is down.
 * Live peers' hooks are preserved; the next boot reinstalls ours with a fresh
 * port. (The `process.exit`/SIGTERM handlers in `registerExitCleanup` cover the
 * paths that bypass `before-quit`.)
 */
export async function closeHookBridge(): Promise<void> {
  if (currentToken) removeOwnHooksSync(currentToken)
  if (serverClose) {
    const c = serverClose
    serverClose = null
    await c()
  }
}
