import { app, ipcMain, type BrowserWindow } from 'electron'
import { createServer, type IncomingMessage } from 'node:http'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import {
  isHookSource,
  isToolGuardSource,
  TOOL_GUARD_MAX_BYTES,
  type HookDecision,
  type HookSource,
  type NormalizedHook
} from './hook-source'
import { adapterFor, knownProviders } from './adapter-registry'
import { connect } from 'node:net'
import { createHmac, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  currentHookEndpoint,
  currentHookProofKey,
  removeHookEndpointSync,
  writeHookEndpoint,
  writeHookProofKey
} from './hook-endpoint-file'
import {
  AGENT_REPLY_NONCE_HEADER,
  AGENT_REPLY_NONCE_RE,
  AGENT_REPLY_PROOF_HEADER
} from '../shared/agent-reply-proof'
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
import { adapterOwner, withOwner } from './monitor/stall-owner'
import {
  askOperator,
  closeProviderApprovals,
  registerProviderApprovals
} from './provider-approvals'

// The public surface moved to the hub; re-exported so no importer changes (ARB-5).
export {
  addTaskEventObserver,
  getTaskStates,
  pruneTaskState,
  type HookTaskEvent,
  type HookPayload
} from './detect/task-state-hub'

/** T545 D1: the provider route, `/agent/<provider>/<token>/<event>`. */
const AGENT_ROUTE = 'agent'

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

/**
 * The synchronous half of one `/agent/<provider>/<token>/<event>` request: parse the body, let the
 * provider normalize it, and hand the bridge event on. Null when the body is not a hook this provider
 * reads. Exported so the perf suite drives the real route without a socket (T545 D8). Parsing the
 * hook and folding it is the adapter's work, so it runs under the adapter's owner (P9).
 */
export function routeAgentHook(
  provider: string,
  event: string,
  raw: string,
  hooks: Required<Pick<HookSource, 'normalizeHook'>>,
  onEvent: (ev: BridgeEvent) => void,
  /** T545 D7: whether the adapter's own proposed answer may be used for this hook's session. */
  ownAllowed: (n: NormalizedHook) => boolean = () => false
): { normalized: NormalizedHook; own: NormalizedHook['answer'] } | null {
  return withOwner(adapterOwner(provider, `hook:${event}`), 'job', () => {
    // T545 E6: a body that is not a JSON object is told to the adapter as an empty one, so it
    // learns of every POST it cannot read.
    let body: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(raw || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        body = parsed as Record<string, unknown>
    } catch {
      // Stays empty.
    }
    let n: NormalizedHook | null = null
    try {
      n = hooks.normalizeHook(event, body)
    } catch {
      n = null
    }
    if (!n) return null
    const cwd = n.body.cwd
    const own = n.answer !== undefined && ownAllowed(n) ? n.answer : undefined
    onEvent({
      sessionId: String(n.body.session_id),
      provider,
      nativeId: n.sessionId,
      ...(n.harnuSessionId !== undefined ? { harnuSessionId: n.harnuSessionId } : {}),
      event: own ? own.event : n.event,
      ts: Date.now(),
      ...(typeof cwd === 'string' && cwd !== '' ? { payload: { cwd } } : {})
    })
    return { normalized: n, own }
  })
}

/** The part of a provider's adapter the `/agent` route calls. */
type AgentHooks = Pick<
  HookSource,
  'normalizeHook' | 'serializeDecision' | 'unreadableReply' | 'replyTo' | 'keyedReplyProof'
>

interface StartedServer {
  port: number
  close: () => Promise<void>
}

/**
 * Bind an `http` server to an ephemeral loopback port. On every
 * `POST /hook/<token>/<event>/<tag>` it validates the token, derives the
 * semantic matcher (URL tag, else the body's `reason`/`source`), reads
 * `session_id` from the body, fires `onEvent`, and answers `200 {}`.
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
     * T545 D1: the translator for a provider posting to `/agent/<provider>/<token>/<event>`, or
     * null for a provider Harnu has no hook-reading adapter for (or whose client is off): 404.
     */
    agentHooks?: (provider: string) => AgentHooks | null
    /**
     * T545 E8: the key a keyed client's reply proof is made with (hex), null while there is none.
     * Absent or null: such a client gets no proof, so its hook fails closed.
     */
    proofKey?: () => string | null
    /**
     * T545 D7: whether an adapter's own proposed answer may be used for this session, a session Harnu
     * launched with the recipient credential. Absent = never: the hook goes through the ordinary gate.
     */
    ownAnswerAllowed?: (provider: string, nativeId: string) => boolean
    /**
     * T545 stp-18: the operator's answer to a provider gate (the Approval Inbox), or null for none.
     * Absent, null, a throw or a rejection: the route answers `{}` and the client's own prompt asks.
     * Never consulted for Claude Code's `/hook`, which answers no decision.
     */
    askOperator?: (provider: string, n: NormalizedHook) => Promise<HookDecision | null>
    /**
     * T545 F6: who answers the guard hook of a provider that has one, on the same route. Null: it has
     * none. A null answer is an unknown event (404); a rejection is a 500, on which the hook denies.
     */
    toolGuard?: (
      provider: string
    ) => ((event: string, body: Record<string, unknown>) => Promise<string | null>) | null
  } = {}
): Promise<StartedServer> {
  /**
   * T545 D1: one POST on the provider route. The provider's adapter puts the body in the bridge's
   * words and the event is observed under the session's address. An answer the adapter wrote itself
   * (`normalized.answer`, T545 D7) goes back first. Otherwise a gate goes to the Approval Inbox
   * (`askOperator`, T545 stp-18) and the operator's Allow or Deny is sent back in the provider's
   * shape; no answer in time, or any error, answers `200 {}` so the CLI's own prompt asks. Never an
   * allow the operator did not give.
   */
  function handleAgentHook(
    req: IncomingMessage,
    respond: (code: number, body?: string) => void,
    provider: string,
    event: string,
    hooks: Required<Pick<HookSource, 'normalizeHook' | 'serializeDecision'>> &
      Pick<HookSource, 'unreadableReply' | 'replyTo'>
  ): void {
    let raw = ''
    req.on('data', (c) => {
      raw += c
      if (raw.length > 1 << 20) req.destroy()
    })
    req.on('error', () => respond(400))
    req.on('end', async () => {
      // T545 D7: the adapter's own answer, only for a session launched with the recipient
      // credential (review of #563). Otherwise the hook is the ordinary event it reports.
      const handled = routeAgentHook(
        provider,
        event,
        raw,
        hooks,
        onEvent,
        (n) => opts.ownAnswerAllowed?.(provider, n.sessionId) === true
      )
      if (!handled) return respond(200, hooks.unreadableReply?.(event) ?? '{}')
      const { normalized, own } = handled
      if (own) return respond(200, hooks.serializeDecision(own.gate, own.decision))
      // T545 E8: an event that is not a gate can carry data back.
      if (!normalized.gate) {
        const reply = hooks.replyTo?.(normalized) ?? null
        if (reply) return respond(200, reply)
      }
      if (!normalized.gate || !opts.askOperator) return respond(200, '{}')
      try {
        const decision = await opts.askOperator(provider, normalized)
        if (!decision) return respond(200, '{}')
        return respond(200, hooks.serializeDecision(normalized.gate, decision))
      } catch (err) {
        console.error('[hook-bridge] provider approval failed (the client asks):', err)
        return respond(200, '{}')
      }
    })
  }

  /** T545 F6: one POST of a guard hook. It opens no row and tells no state. */
  function handleGuardHook(
    req: IncomingMessage,
    respond: (code: number, body?: string) => void,
    provider: string,
    event: string,
    answer: (event: string, body: Record<string, unknown>) => Promise<string | null>
  ): void {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      chunks.push(c)
      size += c.length
      if (size > TOOL_GUARD_MAX_BYTES) req.destroy()
    })
    req.on('error', () => respond(400))
    req.on('end', async () => {
      try {
        const asked = withOwner(adapterOwner(provider, `hook:${event}`), 'job', () => {
          const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined
          return answer(event, body as Record<string, unknown>)
        })
        if (!asked) return respond(500)
        const reply = await asked
        return reply === null ? respond(404) : respond(200, reply)
      } catch (err) {
        console.error('[hook-bridge] a guard hook failed (the call is denied):', err)
        return respond(500)
      }
    })
  }

  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const respond = (code: number, body = '{}'): void => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(body)
      }
      const parts = (req.url ?? '').split('/').filter(Boolean) // ['hook', token, event, tag]
      // Missions v4 S-38: the steward is gone, but a session started before the upgrade may still run
      // the hooks it installed. They are answered with nothing (no steward route is served any more).
      const isRetiredRoute = parts[0] === 'steward' // ['steward', token, route]
      const isDocRead = parts[0] === DOC_READER_ROUTE // ['docread', token, minLines]
      const isMission = parts[0] === MISSION_ROUTE // ['mission', token, 'summary']
      const isAgent = parts[0] === AGENT_ROUTE // ['agent', provider, token, event]
      if (
        req.method !== 'POST' ||
        (parts[0] !== 'hook' && !isRetiredRoute && !isDocRead && !isMission && !isAgent)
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
      if (!constantTimeEqual((isAgent ? parts[2] : parts[1]) ?? '', token)) return respond(403)

      if (isAgent) {
        const guard = parts.length === 4 ? opts.toolGuard?.(parts[1]) : null
        const hooks = parts.length === 4 ? opts.agentHooks?.(parts[1]) : null
        if (!guard && (!hooks?.normalizeHook || !hooks.serializeDecision)) return respond(404)
        // T545 E4: answer the script's nonce, only now that the token checked out, so a hook script can
        // tell this bridge's answer from a stranger's on a reused port (agent-reply-proof.ts). A keyed
        // client (T545 E8) gets a hash made with the proof key, never the nonce itself.
        const header = req.headers[AGENT_REPLY_NONCE_HEADER]
        const nonce =
          typeof header === 'string' && AGENT_REPLY_NONCE_RE.test(header) ? header : null
        const key = hooks?.keyedReplyProof ? (opts.proofKey?.() ?? null) : null
        const proof =
          nonce === null
            ? null
            : !hooks?.keyedReplyProof
              ? nonce
              : key === null
                ? null
                : createHmac('sha256', Buffer.from(key, 'hex')).update(nonce).digest('hex')
        const proven = (code: number, body = '{}'): void => {
          res.writeHead(code, {
            'content-type': 'application/json',
            ...(proof === null ? {} : { [AGENT_REPLY_PROOF_HEADER]: proof })
          })
          res.end(body)
        }
        if (guard) return handleGuardHook(req, proven, parts[1], parts[3], guard)
        if (!hooks?.normalizeHook || !hooks.serializeDecision) return respond(404)
        handleAgentHook(req, proven, parts[1], parts[3], {
          normalizeHook: hooks.normalizeHook,
          serializeDecision: hooks.serializeDecision,
          unreadableReply: hooks.unreadableReply,
          replyTo: hooks.replyTo
        })
        return
      }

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

        const sessionId = String(body.session_id ?? body.sessionId ?? '')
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
        let matcher: string | undefined = tag && tag !== '_' ? tag : undefined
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
        respond(200)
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
/** T545 D1: the endpoint file goes with the bridge, so a hook that runs after it fails closed. */
function removeEndpointFile(): void {
  const path = currentHookEndpoint()
  if (path) removeHookEndpointSync(path)
}

let exitCleanupArmed = false
function registerExitCleanup(): void {
  if (exitCleanupArmed) return
  exitCleanupArmed = true
  process.once('exit', () => {
    removeOwnHooksSync(currentToken)
    removeEndpointFile()
  })
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      removeOwnHooksSync(currentToken) // sync first — gone even if the quit hangs
      removeEndpointFile()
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

/**
 * T545 D1: the provider route's translator. Only a provider whose client is on (`knownProviders`)
 * and whose adapter reads hooks; Claude Code keeps `/hook`, so its own id is refused here too.
 */
function agentHooksFor(provider: string): AgentHooks | null {
  if (provider === DEFAULT_SESSION_PROVIDER || !knownProviders().includes(provider)) return null
  const adapter = adapterFor(provider)
  return isHookSource(adapter) && adapter.normalizeHook && adapter.serializeDecision
    ? adapter
    : null
}

/**
 * T545 F6: where an armed session was armed. Set by `orchestrator-guard.ts`, which imports this file;
 * until then a guard hook gets an error, and denies.
 */
let armedFolderLookup: ((address: string) => Promise<string | null>) | null = null

export function setArmedFolderLookup(fn: (address: string) => Promise<string | null>): void {
  armedFolderLookup = fn
}

/** T545 F6: who answers a provider's guard hook: its adapter, while its client is on. */
function toolGuardFor(
  provider: string
): ((event: string, body: Record<string, unknown>) => Promise<string | null>) | null {
  if (provider === DEFAULT_SESSION_PROVIDER || !knownProviders().includes(provider)) return null
  const adapter = adapterFor(provider)
  if (!isToolGuardSource(adapter)) return null
  return (event, body) =>
    adapter.answerGuardHook(event, body, (address) => {
      if (!armedFolderLookup) throw new Error('the orchestrator guard is not ready')
      return armedFolderLookup(address)
    })
}

/**
 * T545 D7: whether a provider session was launched with the recipient credential, so its adapter's
 * own allow for `message_read` may be used. Wired from `index.ts` (the PTY host owns the stamp, and
 * it imports this module); unwired = never.
 */
let ownAnswerPredicate: ((provider: string, nativeId: string) => boolean) | null = null

export function setOwnAnswerPredicate(fn: (provider: string, nativeId: string) => boolean): void {
  ownAnswerPredicate = fn
}

export async function registerHookBridge(getWindow: () => BrowserWindow | null): Promise<void> {
  currentToken = randomUUID()
  // T545 stp-18: the Approval Inbox for Copilot and Antigravity gates (never Claude's).
  registerProviderApprovals(getWindow)
  const started = await startHookServer((ev) => handleBridgeEvent(ev, getWindow), currentToken, {
    docRead: (minLines, body) => answerDocReadHook(minLines, body),
    missionSummary: async (body) => (await missionSummaryHandler?.(body)) ?? '',
    agentHooks: agentHooksFor,
    proofKey: currentHookProofKey,
    ownAnswerAllowed: (provider, nativeId) => ownAnswerPredicate?.(provider, nativeId) === true,
    askOperator,
    toolGuard: toolGuardFor
  })
  serverClose = started.close
  currentPort = started.port
  // T545 E8: the proof key first, so no hook finds the endpoint without it. A write that fails only
  // means a keyed client launches with no Harnu gate and a running one fails closed.
  try {
    await writeHookProofKey(app.getPath('userData'))
  } catch (err) {
    console.error('[hook-bridge] proof key not written:', err)
  }
  // T545 D1: where a constant-command hook (Copilot's) finds this bridge. A write that fails only
  // means such a hook fails closed; Claude's hooks carry the port in their own config.
  try {
    await writeHookEndpoint(app.getPath('userData'), { port: currentPort, token: currentToken })
  } catch (err) {
    console.error('[hook-bridge] endpoint file not written:', err)
  }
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
  closeProviderApprovals() // settle parked gates with no decision, so each client asks
  if (currentToken) removeOwnHooksSync(currentToken)
  removeEndpointFile()
  if (serverClose) {
    const c = serverClose
    serverClose = null
    await c()
  }
}
