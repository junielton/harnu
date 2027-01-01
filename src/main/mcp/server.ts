/**
 * The keystone shell (T24) of the Harnu MCP control server: a loopback HTTP
 * listener that fronts the MCP SDK transport, gates EVERY tool call through the
 * pure security cores, and actuates the survivors through the renderer bridge /
 * git worktrees.
 *
 * Cloned from `hook-bridge.ts`'s loopback template (`createServer` +
 * `listen(0,'127.0.0.1')`, a per-boot `randomUUID` token, a module-level state +
 * `close*`), with three deliberate divergences:
 *   1. The body is handed to the MCP SDK `StreamableHTTPServerTransport`, not a
 *      hand-rolled responder.
 *   2. Per-session transports are tracked in a `Map` and EACH is `close()`-d on
 *      teardown — a plain `http` `close()` hangs on a live SSE stream.
 *   3. The SDK is loaded by DYNAMIC `import()` inside the async register (the T1
 *      spike contract) so the externalized-main bundle never statically requires
 *      it.
 *
 * SECURITY — the contract this shell MUST preserve (the cores enforce the math;
 * this shell must not weaken the wiring):
 *   - ON by default now ({@link readMcpEnabled} ⇒ `true`) — agents are free by
 *     default, and the operator's kill switch is an explicit `enabled: false`.
 *     `enabled` still flips ONLY after `listen()` resolves and the config file is
 *     written.
 *   - Every call: parseMcpRequest (token / Origin / Host / body-cap) → planToolCall
 *     (audit → permission(kill switch, denylist) → dispatch, or a confirm when the
 *     verb always asks / the operator opted into `ask`) → actuate. A confirm that
 *     times out / aborts / has no window is still a DENY. The audit record is
 *     unconditional — it is what an unattended fleet is accountable through.
 *   - `harnu.mcp.json` is written `0600` in a `0700` dir, ATOMICALLY (temp file +
 *     `rename()`, see {@link atomicWriteFile}), force-rewritten per boot BEFORE
 *     `enabled` flips, and deleted (best-effort) on disable/quit. The pty
 *     provider only injects `--mcp-config` while the server is truly listening
 *     AND a fresh `fs.existsSync` check confirms the file is actually there at
 *     spawn time (T123 §3.1 AC14 / BUG-32) — a session spawned/resumed in the
 *     off/on toggle gap gets `--mcp-config` omitted entirely rather than
 *     pointed at a missing file, so it boots normally without the connector
 *     instead of hard-failing with "MCP config file not found". That spawn-time
 *     check only NARROWS the race, it does not close it — see
 *     {@link shouldInjectMcpConfig}'s docstring for the residual TOCTOU sliver
 *     between the check and the spawned `claude`'s own read of the file.
 *
 * env-bound (HTTP + electron + fs + the SDK) ⇒ e2e-only per ADR-0001.
 */

import { canonicalizeSessionIdArgs } from './session-id-args'
import { app, ipcMain, type BrowserWindow } from 'electron'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { promises as fs, existsSync } from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import { parseMcpRequest, BODY_MAX } from './http-guard'
import { type McpOp, type McpToolDef } from './tool-catalog'
import {
  WIRED_TOOLS,
  workerConfirm,
  type HandlerCaller,
  type ToolHandlerCtx
} from './tool-handlers'
import { getContainersService } from '../containers/containers-ipc'
import { containersConfirmPrompt } from './containers-listing'
import { updateAutomationConfirmPrompt } from './automation-confirm'
import { planToolCall } from './plan-tool-call'
import { isCardSubstrate, MANIFEST_BOOT_LABELS } from '../roadmap-core'
import { buildManifestDisclosure, type ManifestCardRequest } from '../roadmap-ipc'
import { buildPlanInput, strField } from './plan-input'
import { ackIsSuccess, asRecord, errorResult, steerError, textResult } from './tool-result'
import { stashApproval } from './approval-stash'
import { createAuditPersister } from './audit-persist'
import { assemblePolicy } from './policy-assemble'
import { realPathLookup } from './real-paths'
import {
  readMcpEnabled,
  writeMcpEnabled,
  readMcpAsk,
  writeMcpAsk,
  readAgentTerminalWrites,
  writeAgentTerminalWrites,
  readAgentBrowserWrites,
  writeAgentBrowserWrites,
  readMcpAutoRegister,
  writeMcpAutoRegister
} from './prefs'
import { appendAudit, getAuditLog, serializeForPersist, parseFromPersist } from './audit-log'
import { withDeadline, TOOL_CALL_DEADLINE_MS, createDeadlineFlag } from './deadline'
import {
  callIdFor,
  beginCall,
  completeCall,
  forgetCall,
  wasRecentlyFailed
} from './idempotency-registry'
import { createArtifactStore } from '../artifacts/store'
import {
  MCP_SERVER_NAME,
  buildHarnuMcpConfig,
  mcpConfigArgs,
  appManagedMcpArgs,
  shouldInjectMcpConfig
} from './config-file'
import { atomicWriteFile } from './atomic-write'
import { rawRm } from '../raw-fs'
import { readOrCreateToken, readStoredPort, writeStore } from './token-store'
import { buildHarnuMcpInstructions } from './instructions'
import { appLocale } from '../app-locale'
import { memoryLanguageLine } from '../memory-language'
import {
  CONFIRM_WINDOW_MS,
  type ConfirmCore,
  type ConfirmDisclosure,
  type ConfirmOutcome,
  type ManifestCardDisclosure
} from './confirm-core'
import { mergeVerbAllowRule, settingsAllowsVerb, verbAllowRule } from './settings-local'
import { outcomeToStatus, type ApprovalStatusResult } from './approval-status'
import { buildGrantDisclosureText, augmentAckWithGrant } from './grant-core'
import {
  snapshotGrants,
  listGrants,
  reserve,
  remainingFor,
  release,
  revokeGrant,
  addDynamicFolder,
  setGrantChangeListener,
  closeGrants
} from './grant-registry'
import { parsePlanMission } from './validate'
import { parseAgentBootOverride } from './agent-boot'
import { listInflightSessions } from './inflight-session-registry'
import { foldersForAutomationId, setObserverMcpConfigWriter } from '../scheduler-shell'
import {
  mintScopedBearer,
  SCOPED_VERBS,
  scopeCallRefusal,
  isRunScope,
  isJobScope,
  scopedAllowedTools,
  scopeKey,
  verifyScopedBearer,
  type Scope
} from './scope'
import { ensureScopedAttached, verifierRefusal } from '../missions/dispatch'
import { workerEngine } from '../automations/jobs-ipc'
import { inFlightFolderFor } from './agent-inflight-registry'
import { snapshotInheritOnce, addInheritOnce, closeInheritOnce } from './inherit-once-registry'
import type { CommandBridge } from '../command-bridge'
import type { FolderEntry } from '../folder-model'
import { scanFolders } from '../claude-reader'
import {
  normalizePath as realFolderPath,
  readUserProjects,
  setUserProjectInheritAgentControl
} from '../user-projects'
import {
  sessionKeyOfPty,
  setMcpArgsProvider,
  setScopedMcpArgsProvider,
  setSessionMcpProvider
} from '../pty'
import { openerIdOf, sessionRegistration, verifySessionBearer } from './session-bearer'
import { capabilityGates } from '../../shared/capability-gates'
import type { CapabilityManifest, ProviderId } from '../../shared/agent-adapter'
import { canonicalSessionId } from '../../shared/session-id'
import { configureScopedSessionStore } from './scoped-sessions'
import { gateTerminalOp, type TerminalGateState } from '../terminal-gate-core'
import { resolveTerminalGate } from '../terminal-gate'
import {
  browserLeases,
  browserRegistry,
  getBrowserHost,
  noteMcpPort,
  resolveBrowserGate,
  stopAllBrowserCaptures,
  revokeAllBrowserLeases,
  browserClassifyOptions
} from '../browser/browser-service'
import { browserWriteQueue } from '../browser/write-queue'
import { leaseConfirmPrompt } from '../browser/lease-confirm-text'
import { classifyOrigin, hostOf } from '../browser/origin-class'
import { gateBrowserOpDetailed, isBrowserOp, type BrowserGateInput } from '../browser/access'
import { terminalLeases } from '../terminal-lease'
import { terminalRegistry } from '../terminal-registry'
import { auditField } from '../terminal-keys'
import { terminalWriteQueue } from '../terminal-write-queue'
import { escapeForConfirm, shortPaneId } from '../terminal-confirm-text'
import { scrubTerminalText } from '../scrub-terminal'
import { shapeDenial } from './deny-hint'
import { isFolderDenied } from './permission-core'
import { previewWorktreeCommands, worktreeInheritOfferForTarget } from '../worktree-ipc'
import { writeWorktreeInheritControl } from './worktree-inherit-prefs'
import { withRunInterval } from '../automations/run-ledger'

/** The side-effecting collaborators the integrator wires into the server. */
export interface McpServerDeps {
  /** The renderer command bridge (`create_session` / `spawn_terminal` actuation). */
  bridge: CommandBridge
  /** The fail-closed confirm gate every mutation is parked in. */
  confirm: ConfirmCore
}

// ---- Module-level lifecycle state (mirrors the hook-bridge shell) -----------

/** The live HTTP listener, or `null` when the server is stopped. */
let httpServer: Server | null = null
/** The loopback port `listen()` resolved to (the stored port, or a fresh one). */
let listeningPort = 0
/**
 * Bearer secret the spawned `claude` must present. Persisted across restarts
 * via {@link readOrCreateToken} (ADR-0004 / BUG-35) — no longer a fresh
 * `randomUUID()` per boot, so an already-running session's `--mcp-config`
 * keeps authenticating after the control server restarts.
 */
let token = ''
/**
 * Set by {@link start} when the stored port (from a prior boot) was taken and
 * a fresh ephemeral port had to be bound instead (D3). `null` when the
 * current port matches what was persisted. Surfaced read-only via
 * `mcp:status` — sessions spawned before this restart cannot reach the new
 * port and must be resumed to reconnect.
 */
let portFallbackWarning: string | null = null
/**
 * True ONLY when the listener is up AND the config file is written. The pty
 * provider gates `--mcp-config` injection on this, so a half-started server can
 * never leak a config to a spawned session.
 */
let running = false
/**
 * T93 auto-register opt-out, cached synchronously so the pty arg-build step (sync)
 * can read it without an await. Default ON; hydrated from disk in
 * {@link registerMcpServer} and kept fresh on every `mcp:autoRegister:set`. The
 * injection is gated on `running && autoRegisterEnabled` — either off withholds the
 * whole `--mcp-config` + `--allowedTools mcp__harnu,mcp__capy` injection from spawned sessions.
 */
let autoRegisterEnabled = true
/** Per-MCP-session transports, keyed by the SDK-minted session id. */
const transports = new Map<string, StreamableHTTPServerTransport>()

/**
 * Who a call comes from. Absent = an ordinary MCP client (the main bearer).
 *
 * Missions v4 S-25: a `scoped` caller is a session Harnu spawned (a worker or a verifier of one step)
 * or the observe worker of one folder, recognised by its scoped bearer. `scope.sessionId` is the
 * caller's id. The server — not the model's obedience to argv — enforces its role.
 */
export type McpCaller = HandlerCaller

/** The key an MCP session is bound to: the scope's key, or '' (ordinary). */
const callerKey = (caller?: McpCaller): string => (!caller ? '' : scopeKey(caller.scope))

/**
 * Missions v4 S-24: who is calling the tool call now in flight, as the transport proved it. Set in
 * {@link handleToolCall} around the whole pipeline (so the confirm and queue paths inherit it) and
 * read by {@link actuate}, which puts it in the handler's `ctx.caller`: the v4 mission verbs build
 * the caller's actor from it, never from an argument. Absent = an ordinary client.
 */
const callerOfCall = new AsyncLocalStorage<HandlerCaller>()

/** The session the connection of the call in progress proves (ADR-0031), carried as `callerOfCall` is. */
const openerOfCall = new AsyncLocalStorage<string | undefined>()

/** The caller each open MCP session was opened by ('' = ordinary), so a session id cannot be borrowed. */
const transportCallers = new Map<string, string>()
/** Injected deps (bridge + confirm); set in {@link registerMcpServer}. */
let deps: McpServerDeps | null = null

/** Best-effort parse of a tool result's JSON text payload (for the stash). */
function resultPayload(res: CallToolResult): unknown {
  const first = res.content?.[0]
  if (!first || first.type !== 'text' || typeof first.text !== 'string') return undefined
  try {
    return JSON.parse(first.text)
  } catch {
    return first.text
  }
}

/** Race a parked confirm's settle against the inline window; 'PENDING' on timeout. */
function raceSettle(
  settled: Promise<ConfirmOutcome>,
  ms: number
): Promise<ConfirmOutcome | 'PENDING'> {
  return Promise.race([
    settled,
    new Promise<'PENDING'>((res) => setTimeout(() => res('PENDING'), ms))
  ])
}

/** Audit a confirm settle (deny reasons only; an allow rides the mutation's own path). */
function auditConfirmDeny(tool: string, folder: string, reason: string): void {
  appendAudit({
    ts: Date.now(),
    tool,
    folder,
    verdict: 'deny',
    disclosedPayloadSummary: 'none',
    result: `CONFIRM_${reason}`
  })
  auditPersister.schedule()
}

// ---- SDK handles captured after the dynamic import --------------------------

let McpServerCtor: typeof McpServer | null = null
let TransportCtor: typeof StreamableHTTPServerTransport | null = null
let isInitializeRequestFn: (value: unknown) => boolean = () => false

// ---- File paths -------------------------------------------------------------

/** `<userData>/harnu.mcp.json` — the `--mcp-config` document for spawned `claude`. */
function configPath(): string {
  return path.join(app.getPath('userData'), 'harnu.mcp.json')
}

/**
 * `<userData>/capy.mcp.json` — the pre-rename config document. Never read any more,
 * but it carries a live bearer token, so it is unlinked rather than left behind.
 */
function legacyConfigPath(): string {
  return path.join(app.getPath('userData'), 'capy.mcp.json')
}

/** `<userData>/mcp-audit.json` — the persisted audit ring. */
function auditPath(): string {
  return path.join(app.getPath('userData'), 'mcp-audit.json')
}

// ---- Config-file lifecycle (0600 in a 0700 dir, per-boot rewrite) ----------

/**
 * Force-write `harnu.mcp.json` (0600) in the userData dir (0700), ATOMICALLY
 * (T123 §3.1 AC15 / BUG-32): {@link atomicWriteFile} writes a `0600` temp file
 * in the same directory then `rename()`s it over the target, so a concurrent
 * reader (a `claude-*` spawn resolving `--mcp-config` at the exact moment of a
 * server restart) never observes a partial/truncated file — only the complete
 * prior content or the complete new content.
 */
async function writeConfigFile(port: number, secret: string): Promise<void> {
  const dir = app.getPath('userData')
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  // Best-effort tighten an existing dir (mkdir's mode is ignored if it exists;
  // a no-op on platforms that don't honor POSIX modes).
  await fs.chmod(dir, 0o700).catch(() => {})
  const body = JSON.stringify(buildHarnuMcpConfig({ port, token: secret }), null, 2) + '\n'
  await atomicWriteFile(configPath(), body, 0o600)
  await fs.unlink(legacyConfigPath()).catch(() => {})
}

/** Delete `harnu.mcp.json` (best-effort) so no stale endpoint survives a stop. */
async function deleteConfigFile(): Promise<void> {
  await fs.unlink(configPath()).catch(() => {})
  await fs.unlink(legacyConfigPath()).catch(() => {})
  await clearScopedConfigs()
}

// ---- Scoped credentials (Missions v4 S-25) -----------------------------------------------------

/** `<userData>/scoped-mcp` — one 0600 config per session Harnu spawned (each holds a live bearer). */
function scopedDir(): string {
  return path.join(app.getPath('userData'), 'scoped-mcp')
}

/** Remove every scoped config: a credential does not outlive the boot (or the stop) that minted it. */
async function clearScopedConfigs(): Promise<void> {
  await rawRm(scopedDir(), { recursive: true, force: true }).catch(() => {})
}

/**
 * Write the `--mcp-config` document of one scoped caller (its own bearer, the control server's URL) and
 * return its path, or `undefined` when the server is not up or the operator opted out of auto-register.
 * The bearer is derived from the server secret and lives only in this 0600 file in a 0700 directory:
 * `claude` reads it, and the argv, the model and the logs see only the path.
 */
export async function writeScopedMcpConfig(scope: Scope): Promise<string | undefined> {
  if (!running || !autoRegisterEnabled || listeningPort === 0) return undefined
  try {
    const name =
      scope.role === 'observer'
        ? `observer-${createHash('sha256').update(scope.folder).digest('hex').slice(0, 16)}`
        : scope.role === 'run' || scope.role === 'job'
          ? `${scope.role}-${scope.sessionId}`
          : `${scope.sessionId}`
    const doc = buildHarnuMcpConfig({ port: listeningPort, token: mintScopedBearer(token, scope) })
    await fs.mkdir(scopedDir(), { recursive: true, mode: 0o700 })
    const file = path.join(scopedDir(), `${name}.json`)
    await atomicWriteFile(file, JSON.stringify(doc, null, 2) + '\n', 0o600)
    return file
  } catch {
    return undefined
  }
}

/** The argv that gives a spawned session its scoped verbs: its config's path and the role's allow rules. */
async function scopedMcpArgsFor(scope: Scope): Promise<string[]> {
  const file = await writeScopedMcpConfig(scope)
  return file ? [...mcpConfigArgs(file), '--allowedTools', scopedAllowedTools(scope).join(',')] : []
}

// ---- Session credentials (ADR-0031) ------------------------------------------------------------

/** The spawns that hold a credential right now, by `ptyId`, with the provider each one runs. */
const sessionSpawns = new Map<string, ProviderId>()

function sessionConfigPath(ptyId: string): string {
  return path.join(scopedDir(), `session-${ptyId}.json`)
}

/** The registration every ordinary spawn got before ADR-0031: one config, one secret, for all. */
function sharedMcpArgs(): string[] {
  return appManagedMcpArgs(
    shouldInjectMcpConfig(running, autoRegisterEnabled, existsSync(configPath())),
    configPath()
  )
}

/**
 * The MCP argv of one ordinary spawn: a config of its own when its provider's connection names the
 * session, so the server can tell which one opened a thing. It grants what the shared config grants.
 * Whatever goes wrong, the session still starts with the shared config and is merely unattributed.
 */
export async function sessionMcpArgs(
  ptyId: string,
  manifestOf: () => Promise<CapabilityManifest>
): Promise<string[]> {
  const shared = sharedMcpArgs()
  if (shared.length === 0) return []
  try {
    const manifest = await manifestOf()
    const gates = capabilityGates(manifest)
    if (!gates.mcpVerbs.on) return []
    if (!gates.openerProof.on) return shared
    const { name, url, headers } = sessionRegistration(
      { port: listeningPort, secret: token },
      ptyId
    )
    const file = sessionConfigPath(ptyId)
    await fs.mkdir(scopedDir(), { recursive: true, mode: 0o700 })
    const doc = { mcpServers: { [name]: { type: 'http', url, headers } } }
    await atomicWriteFile(file, JSON.stringify(doc, null, 2) + '\n', 0o600)
    sessionSpawns.set(ptyId, manifest.provider)
    return appManagedMcpArgs(true, file)
  } catch {
    return shared
  }
}

/** The terminal ended: its credential stops working and its file goes. */
export function releaseSessionMcp(ptyId: string): void {
  if (!sessionSpawns.delete(ptyId)) return
  void rawRm(sessionConfigPath(ptyId), { force: true }).catch(() => {})
}

/** The session a proven spawn's terminal holds now. */
function openerOfSpawn(ptyId: string): string | undefined {
  const provider = sessionSpawns.get(ptyId)
  return provider ? openerIdOf(provider, sessionKeyOfPty(ptyId)) : undefined
}

/** What an MCP session id belongs to: a caller, or the one spawn whose credential opened it. */
function bindingKey(caller: McpCaller | undefined, spawnId: string | undefined): string {
  return spawnId ? `session:${spawnId}` : callerKey(caller)
}

// ---- Audit persistence ------------------------------------------------------

/** Hydrate the in-memory audit ring from `<userData>/mcp-audit.json` (best-effort). */
async function loadAudit(): Promise<void> {
  try {
    parseFromPersist(await fs.readFile(auditPath(), 'utf8'))
  } catch {
    /* no file yet / corrupt → start empty (parseFromPersist already fail-soft) */
  }
}

/** Persist the audit ring (best-effort; never throws into the request path). */
async function persistAudit(): Promise<void> {
  try {
    await fs.mkdir(app.getPath('userData'), { recursive: true })
    await fs.writeFile(auditPath(), serializeForPersist(), 'utf8')
  } catch (err) {
    console.error('[mcp] audit persist failed:', err)
  }
}

/**
 * Trailing-coalesce persister over {@link persistAudit} (T26): the request path
 * calls `schedule()` (one write per burst window instead of a full-ring
 * `fs.writeFile` per tool call); `stop()` calls `flush()` so the tail is never
 * lost on disable/quit.
 */
const AUDIT_PERSIST_DEBOUNCE_MS = 750
const auditPersister = createAuditPersister({
  persist: persistAudit,
  delayMs: AUDIT_PERSIST_DEBOUNCE_MS,
  setTimer: (cb, ms) => setTimeout(cb, ms),
  clearTimer: (h) => clearTimeout(h)
})

// ---- Tool-call composition (the security order lives in planToolCall) -------

/** T104: narrow `submit_manifest`'s raw `cards` arg into typed per-card requests. */
function manifestCardRequestsFrom(args: Record<string, unknown>): ManifestCardRequest[] {
  if (!Array.isArray(args.cards)) return []
  const out: ManifestCardRequest[] = []
  for (const raw of args.cards) {
    if (typeof raw !== 'object' || raw === null) continue
    const rec = raw as Record<string, unknown>
    const slug = strField(rec, 'slug')
    if (!slug) continue
    const entry: ManifestCardRequest = { slug }
    const substrateArg = strField(rec, 'substrate')
    if (substrateArg && isCardSubstrate(substrateArg)) entry.substrate = substrateArg
    const model = strField(rec, 'model')
    if (model) entry.model = model
    const effort = strField(rec, 'effort')
    if (effort) entry.effort = effort
    out.push(entry)
  }
  return out
}

/** T104: a dirigible message for why `submit_manifest` couldn't resolve one card. */
function manifestBuildErrorMessage(err: { code: string; slug: string }): string {
  switch (err.code) {
    case 'verifier-role':
      return verifierRefusal(err.slug)
    case 'card-done':
      return `CARD_CLOSED: card "${err.slug}" is already done — a manifest cannot include a closed card.`
    case 'contains-secret':
      return `CONTAINS_SECRET: card "${err.slug}"'s body looks like it contains a secret — refusing to fold it into a boot prompt.`
    case 'not-found':
      return `NOT_FOUND: no card "${err.slug}" exists on this board.`
    default:
      return `BAD_ARGS: invalid slug "${err.slug}".`
  }
}

/**
 * T63/BUG-10: a malformed `create_session` `bootOverride` returns a structured,
 * steering error — NEVER the old silent drop that quietly launched the operator's
 * global model instead of the requested one. Names the allowlist so the agent can
 * retry precisely (errors-that-steer, T44 S1).
 */
function invalidBootOverrideError(reason: string): CallToolResult {
  const denial = {
    error: 'INVALID_BOOT_OVERRIDE',
    message: `The bootOverride was rejected and NOT applied: ${reason}`,
    nextActions: [
      {
        do: 'Pass bootOverride as a JSON object with only { model?, effort? } — both optional strings, e.g. {"model":"sonnet","effort":"high"}.',
        why: 'Only the model + effort capacity knobs are allowlisted at agent boot; every other launch field is a privilege-escalation vector and is refused.'
      }
    ]
  }
  return { content: [{ type: 'text', text: JSON.stringify(denial) }], isError: true }
}

/** Resolve the owning folder path of a session id (or `undefined` if unknown). */
function findSessionFolder(folders: FolderEntry[], sessionId: string): string | undefined {
  if (!sessionId) return undefined
  for (const f of folders) {
    for (const s of f.sessions) {
      if (s.sessionId === sessionId) return s.projectPath
    }
  }
  return undefined
}

/**
 * T215: the gate folder for a verb that carries ONLY a `sessionId` — the
 * disk scan FIRST, then the two in-flight registries.
 *
 * Why the widening is load-bearing rather than defensive: `findSessionFolder`
 * scans sessions with a transcript ON DISK. A live-but-born-synthetic session
 * (`synthetic-<uuid>` — the renderer's `liveTerminals` key, which
 * `PtySessionIndex` happily holds) has no scan row, so the gate folder resolves
 * to `undefined` and the call dies as `FOLDER_NOT_ALLOWED` before any handler
 * runs. That is the same mechanism behind T213's finding that 19 of 28 bound
 * cards carry a dangling `synthetic-` id: a synthetic id is real to the PTY
 * index and invisible to the folder scan. `get_session`'s HANDLER already
 * consults these registries for a spawning id; this lifts the same lookup to
 * the gate, where a `sessionId`-only mutation needs it.
 *
 * `get_session`'s own gate resolution is deliberately left untouched.
 */
function resolveSessionGateFolder(folders: FolderEntry[], sessionId: string): string | undefined {
  const onDisk = findSessionFolder(folders, sessionId)
  if (onDisk) return onDisk
  const registered = listInflightSessions().find((e) => e.syntheticId === sessionId)
  if (registered) return registered.folderPath
  return inFlightFolderFor(sessionId)
}

/**
 * Build the B2 disclosure the operator sees before approving an agent mutation:
 * the ACTUAL action + the verbatim agent-supplied prompt (the prompt-injection
 * surface), the resolved permission mode (agent sessions are force-downgraded to
 * `default`, never inheriting skip-perms), and any non-default launch flags the
 * agent requested (bootOverride is allowlisted to model/effort by `agent-boot`).
 * A generic "requests X" line is not a control — you cannot approve what you
 * cannot see. Most of the disclosure lives in the `prompt` string the overlay
 * renders verbatim; for `create_worktree` the resolved `WORKTREE.md` shell
 * commands that will run (the RCE surface) are additionally disclosed in the
 * dedicated `commands` field (T08). Async because that resolution reads disk.
 */
async function buildConfirmDisclosure(
  op: McpOp,
  args: Record<string, unknown>,
  folder: string,
  /**
   * T72: set when this confirm is an inheritance-DISCOVERY (a mutation denied in a
   * canonical worktree of an already-allowed repo). Overrides the op-specific
   * disclosure with the contextual "inherit agent control?" variant that names the
   * parent repo and narrates all three senses (Always / Only this / Deny).
   */
  inheritDiscovery?: { repoRoot: string; worktree: string }
): Promise<{
  prompt: string
  permissionMode: string
  nonDefaultFlags: string[]
  commands: string[]
  /** T61: whether to render the agent-control-inheritance opt-out checkbox. */
  worktreeInheritOffer?: boolean
  /** T72: whether to render the inheritance-discovery scope selector. */
  inheritDiscoveryOffer?: boolean
  /** T104: the submit_manifest checklist rows, resolved from disk. */
  manifestCards?: ManifestCardDisclosure[]
  /** T104: the whole-batch cost-estimate note. */
  manifestCostNote?: string
}> {
  // T72: the discovery variant is disclosure-shape-independent of the op — it names
  // the nexus (this worktree belongs to a repo you already allow) and every scope,
  // so the parked Inbox row (no selector) still conveys all three. The prompt is
  // built here (verbatim narration, like the other prompts); the overlay adds the
  // segmented Always/Only-this selector via i18n. `inheritDiscoveryOffer` flags it.
  if (inheritDiscovery) {
    const wtName = path.basename(inheritDiscovery.worktree)
    const repoName = path.basename(inheritDiscovery.repoRoot)
    const action =
      op === 'create_session'
        ? 'Create a session'
        : op === 'spawn_terminal'
          ? 'Spawn a terminal'
          : op === 'create_worktree'
            ? 'Create a worktree'
            : `Run ${op}`
    const prompt =
      `${action} in worktree "${wtName}".\n\n` +
      `This worktree belongs to "${repoName}", which you already allow for agents. ` +
      `Inherit agent control here so agents can act in it without a separate "Allow agent control"?\n\n` +
      `• Always — worktrees of this type (.claude/worktrees/*) inherit automatically ` +
      `from now on; revocable by turning off agent control on the repo.\n` +
      `• Only this — allow just this worktree, just this app session.\n` +
      `• Deny — keep it blocked (the fail-closed default).`
    return {
      prompt,
      permissionMode: 'default',
      nonDefaultFlags: [],
      commands: [],
      inheritDiscoveryOffer: true
    }
  }
  switch (op) {
    case 'create_session': {
      const kind = strField(args, 'kind') ?? 'new'
      const prePrompt = strField(args, 'prePrompt')
      const flags: string[] = []
      const boot = asRecord(args.bootOverride)
      const model = strField(boot, 'model')
      const effort = strField(boot, 'effort')
      if (model) flags.push(`model=${model}`)
      if (effort) flags.push(`effort=${effort}`)
      const prompt =
        `Create a new Claude session (${kind}) in:\n  ${folder}\n\n` +
        (prePrompt ? `Initial prompt:\n\n${prePrompt}` : 'No initial prompt.')
      return { prompt, permissionMode: 'default', nonDefaultFlags: flags, commands: [] }
    }
    case 'spawn_terminal': {
      const wt = strField(args, 'worktreePath') ?? folder
      return {
        prompt: `Spawn a split shell terminal in:\n  ${wt}`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
    }
    case 'send_terminal': {
      // T474 B6 (spec §6.3): what the operator needs to decide — which terminal, where, and the
      // exact first send. Everything about the terminal comes from the registry, never from the
      // agent's arguments, and the program-set title (untrusted, R14) is NEVER shown. The agent's
      // text is shown IN FULL, with invisible and direction-changing characters spelled out, and
      // with its length, so a padded or reordered line cannot pass for something shorter.
      const terminalId = strField(args, 'terminalId') ?? ''
      const rec = terminalRegistry.get(terminalId)
      const home = os.homedir()
      const tilde = (p: string): string =>
        p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p
      const keys = Array.isArray(args.keys) ? (args.keys as unknown[]).map(String) : []
      const input = typeof args.input === 'string' ? args.input : ''
      const where = rec ? rec.folder : folder
      const prompt =
        `An agent wants to type into a terminal.\n\n` +
        `Terminal: ${path.basename(where) || where} (${escapeForConfirm(shortPaneId(terminalId))})\n` +
        `Working directory: ${tilde(where)}\n` +
        `Folder: ${tilde(folder)}\n\n` +
        `The first thing it would type:\n` +
        `  Text (${[...input].length} characters): ${input === '' ? '(none)' : `"${escapeForConfirm(input)}"`}\n` +
        `  Keys (${keys.length}): ${keys.length === 0 ? '(none)' : keys.map(escapeForConfirm).join(', ')}\n\n` +
        `Allow lets agents type into this terminal until it has had no writes for 10 minutes. ` +
        `The permission belongs to the terminal, not to the agent that asked. ` +
        `Nothing is typed when you Allow: the agent is told to look at the screen and send again. ` +
        `Deny blocks sends to this terminal for 5 minutes.`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    case 'adopt_folder': {
      // Reachable only in the `ask` mode (this verb runs free by default). The copy
      // must not promise a second gate that no longer exists: pinning IS the grant
      // now — agents can act in the folder immediately, and blocking it afterwards
      // is the folder-menu opposite.
      return {
        prompt: `Pin this existing folder into the sidebar:\n  ${folder}\n\nNo files are created or changed. Agents can act in it immediately — create sessions, spawn terminals, read transcripts. Block it from the folder menu if you don't want that.`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
    }
    case 'create_worktree': {
      const branch = strField(args, 'branch') ?? '(unnamed)'
      // This card: `base` (not the never-schema'd `baseRef`) is the explicit-fork param.
      const baseRef = strField(args, 'base')
      const ref = strField(args, 'ref')
      // Resolve the WORKTREE.md commands this create will actually run (read-only)
      // and disclose them — this op runs committed shell scripts via `sh -c` (T08).
      const preview = await previewWorktreeCommands(folder, branch, baseRef)
      let prompt = `Create a git worktree in repo:\n  ${folder}\n\nWorktree dir named: ${branch}`
      // T44 S2: disclose whether this checks out an EXISTING ref or branches anew.
      if (ref) prompt += `\nChecks out existing ref: ${ref}`
      else {
        prompt += `\nNew branch: ${branch}`
        if (baseRef) prompt += `\nBase ref: ${baseRef}`
      }
      if (preview.target) prompt += `\nWorktree dir: ${preview.target}`
      // The rollback `remove` runs only on failure, so it goes in the narrative,
      // not the success-path `commands` array (which the overlay renders as "will run").
      if (preview.removeOnFailure)
        prompt += `\n\nOn failure, rollback runs:\n  ${preview.removeOnFailure}`
      if (preview.warnings.length)
        prompt += `\n\n(disclosure warnings: ${preview.warnings.join('; ')})`
      // T61: when the global opt-in is ON and this worktree's canonical parent repo
      // is agent-allowed, offer to let the new worktree inherit that control (an
      // opt-out checkbox, default checked). Disclose it in the prompt too so the
      // parked-Inbox surface (which has no checkbox) still shows what will happen.
      const worktreeInheritOffer = await worktreeInheritOfferForTarget(preview.target)
      if (worktreeInheritOffer)
        prompt +=
          '\n\nThis worktree will INHERIT agent control from the repo — agents may act ' +
          'in it without a separate grant. Uncheck below to deny; you can revoke it later ' +
          'by turning off agent control on the repo.'
      return {
        prompt,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: preview.commands,
        worktreeInheritOffer
      }
    }
    case 'plan_mission': {
      // T44 S5: the SINGLE mission-grant approval — verbatim scope disclosure.
      const parsed = parsePlanMission(args)
      const prompt = parsed.ok
        ? buildGrantDisclosureText(parsed.value)
        : `Invalid mission grant request: ${parsed.detail}`
      return { prompt, permissionMode: 'grant', nonDefaultFlags: [], commands: [] }
    }
    case 'memory_append': {
      // T79: disclose WHAT lands in project memory — the page, the write mode
      // (hot=replace, else body-append), and the verbatim entry (which the
      // operator must see; provenance is stamped by Harnu, not the agent).
      const page = strField(args, 'page') ?? '(unnamed)'
      const entry = strField(args, 'entry') ?? ''
      const mode = page === 'hot' ? 'REPLACE the hot snapshot' : 'append to the body'
      const prompt =
        `Write to this project's memory (${page}) in repo:\n  ${folder}\n\n` +
        `Action: ${mode}. Frontmatter/status is never touched; Harnu stamps provenance.\n\n` +
        `Entry:\n\n${entry}`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    case 'open_file': {
      // T74 S4: the disclosure MUST show the (containment-checked) file path — the
      // whole point of the verb is "can I interrupt you with THIS?". It only opens a
      // read-only viewer, in the background (no focus steal), and touches no files.
      const p = strField(args, 'path') ?? '(unnamed)'
      const prompt =
        `Open a READ-ONLY markdown viewer for:\n  ${p}\n\n` +
        `in folder:\n  ${folder}\n\n` +
        `No files are created or changed. The pane opens in the background — it will not steal focus.`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    case 'save_artifact': {
      const title = strField(args, 'title') ?? '(untitled)'
      const prompt = `Save the artifact "${title}" (${strField(args, 'kind') ?? 'doc'}) in ${folder}`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    case 'submit_manifest': {
      // T104 §2.1: the verb IS the gate request — this disclosure is the ONLY
      // surface, so it must be built from disk (never the agent's text) and it
      // must be COMPLETE: any one card the server can't resolve refuses the whole
      // batch (AC-1), rather than silently disclosing a partial list.
      const cards = manifestCardRequestsFrom(args)
      const note = strField(args, 'note')
      if (cards.length === 0) {
        return {
          prompt: 'BAD_ARGS: submit_manifest requires at least one card.',
          permissionMode: 'default',
          nonDefaultFlags: [],
          commands: []
        }
      }
      const built = await buildManifestDisclosure(folder, cards, MANIFEST_BOOT_LABELS)
      if (!built.ok) {
        return {
          prompt: `Cannot build this dispatch manifest: ${manifestBuildErrorMessage(built)}`,
          permissionMode: 'default',
          nonDefaultFlags: [],
          commands: []
        }
      }
      const manifestCards: ManifestCardDisclosure[] = built.resolved
      const summary = manifestCards
        .map((c, i) => {
          const bits = [c.kind, c.complexity, c.substrate, c.model].filter(Boolean).join(', ')
          const gapNote = c.gaps.length ? ` [gaps: ${c.gaps.join('; ')}]` : ''
          return `${i + 1}. ${c.slug} — ${c.title}${bits ? ` (${bits})` : ''}${gapNote}`
        })
        .join('\n')
      const prompt =
        `Dispatch manifest for ${manifestCards.length} card(s), IN THIS ORDER, in:\n  ${folder}\n\n` +
        summary +
        '\n\nNo cost history yet — cost estimate unavailable.' +
        (note ? `\n\nNote from the agent:\n${note}` : '') +
        '\n\nUncheck any card below to leave it out — unchecked cards are left exactly as they are (organizable, not denied).'
      return {
        prompt,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: [],
        manifestCards,
        manifestCostNote: 'No usage history yet — cost estimate unavailable.'
      }
    }
    case 'delete_card': {
      // T148: unlike its archive_card sibling (silent-allowed), this verb ALWAYS
      // reaches this confirm — it's the only safety net before an irreversible
      // file delete, so the disclosure names exactly what's being removed.
      const slug = strField(args, 'slug') ?? '(unknown)'
      const prompt =
        `Permanently delete roadmap card "${slug}" in:\n  ${folder}\n\n` +
        `This removes the card's file for good — there is no undo. Archive it instead if you might want it back.`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    // T308: reached whenever `create_worker`'s base verdict is `confirm` — in
    // the default free mode that is ONLY `mode: 'act'` (tool-catalog.ts's
    // `forceConfirmFor`); under the operator's `ask` friction mode BOTH modes
    // land here, so the copy must read honestly for either.
    case 'create_worker': {
      const name = strField(args, 'name') ?? '(unnamed)'
      const modeArg = strField(args, 'mode')
      const mode = modeArg === 'act' ? 'act' : 'observe'
      const prompt = strField(args, 'prompt') ?? '(no prompt)'
      const everyMinutes = typeof args.everyMinutes === 'number' ? args.everyMinutes : undefined
      const cadence =
        everyMinutes !== undefined
          ? `every ${everyMinutes} minute${everyMinutes === 1 ? '' : 's'}`
          : '(no cadence given)'
      const lead =
        mode === 'act'
          ? `Create an ACT automation "${name}" in:\n  ${folder}\n\nThis automation runs with PERMISSIONS BYPASSED and the full toolset, and does NOT stop at the Approval Inbox — it is a second, unsupervised body that acts on cadence (${cadence}) until you disable it.`
          : `Create an observe automation "${name}" in:\n  ${folder}\n\nCadence: ${cadence}. Read-only by allowlist.`
      // BUG-166: the other input that forces this confirm. Named in plain words, because the
      // operator is the only thing between a successful prompt injection and their local files.
      const networkNote =
        args.allowNetwork === true
          ? `\n\nNETWORK ACCESS ON: this automation gets WebFetch. Combined with reading any file you can read, it can send data from those files to the internet, and a prompt injection in anything it reads is enough to try.`
          : ''
      return {
        prompt: `${lead}${networkNote}\n\nPrompt:\n\n${prompt}`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
    }
    // T316: reached whenever `update_worker`'s base verdict is `confirm` — in
    // the default free mode that is ONLY `set.mode === 'act'` or `set.prompt`
    // present (tool-catalog.ts's `forceConfirmFor`); under the operator's
    // `ask` friction mode EVERY edit lands here, so the copy must read
    // honestly either way.
    case 'update_worker': {
      const id = strField(args, 'id') ?? '(unknown)'
      const set = asRecord(args.set)
      const job = workerEngine()?.get(id)
      if (job) {
        return {
          prompt: updateWorkerJobPrompt(job.goal, id, folder, set),
          permissionMode: 'default',
          nonDefaultFlags: [],
          commands: []
        }
      }
      const changing = Object.keys(set)
      const mode = strField(set, 'mode')
      const prompt = strField(set, 'prompt')
      const systemPrompt = strField(set, 'systemPrompt')
      const lead =
        mode === 'act'
          ? `Flip automation ${id} to ACT in:\n  ${folder}\n\nFrom its next run on, this automation runs with PERMISSIONS BYPASSED and the full toolset, and does NOT stop at the Approval Inbox.`
          : `Edit automation ${id} in:\n  ${folder}\n\nFields changing: ${changing.length > 0 ? changing.join(', ') : '(none)'}.`
      const promptNote = prompt !== undefined ? `\n\nNew prompt:\n\n${prompt}` : ''
      // The system prompt is a second unattended body (`--system-prompt`), so it
      // gets the same verbatim disclosure the prompt does.
      const systemPromptNote =
        systemPrompt !== undefined ? `\n\nNew system prompt:\n\n${systemPrompt}` : ''
      const networkNote =
        set.allowNetwork === true
          ? `\n\nNETWORK ACCESS ON: from its next run on, this automation gets WebFetch. Combined with reading any file you can read, it can send data from those files to the internet, and a prompt injection in anything it reads is enough to try.`
          : ''
      return {
        prompt: `${lead}${networkNote}${promptNote}${systemPromptNote}`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
    }
    // T329: remove_containers ALWAYS reaches this confirm; stop_containers
    // does on `force: true`; under `ask` all three do. The copy names each
    // stack with its verdict and path from the last scan.
    case 'stop_containers':
    case 'start_containers':
    case 'remove_containers': {
      const snap = getContainersService()?.snapshot() ?? null
      const prompt = containersConfirmPrompt(op, args, snap)
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    // Automations P3 S-6: the automation verbs confirm on the same inputs as the worker verbs, and
    // the copy names every project, since one automation runs in each of them.
    case 'create_automation': {
      const name = strField(args, 'name') ?? '(unnamed)'
      const act = strField(args, 'mode') === 'act'
      const projects = (Array.isArray(args.folders) ? args.folders : []).map(String)
      const when = JSON.stringify(args.triggers ?? [])
      const lead = act
        ? `Create an ACT automation "${name}". It runs with PERMISSIONS BYPASSED and the full toolset, and does NOT stop at the Approval Inbox, in every project below, until you disable it.`
        : `Create an observe automation "${name}". Read-only by allowlist.`
      const networkNote =
        args.allowNetwork === true
          ? `\n\nNETWORK ACCESS ON: each run gets WebFetch. Combined with reading any file you can read, it can send data from those files to the internet.`
          : ''
      const systemPrompt = strField(args, 'systemPrompt')
      const systemNote = systemPrompt !== undefined ? `\n\nSystem prompt:\n\n${systemPrompt}` : ''
      return {
        prompt: `${lead}\n\nProjects:\n${projects.map((f) => `  ${f}`).join('\n')}\n\nWhen: ${when}${networkNote}\n\nPrompt:\n\n${strField(args, 'prompt') ?? '(no prompt)'}${systemNote}`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
    }
    case 'update_automation': {
      const id = strField(args, 'id') ?? '(unknown)'
      const set = asRecord(args.set)
      const projects = foldersForAutomationId(id) ?? []
      return {
        prompt: updateAutomationConfirmPrompt(id, set, projects),
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
    }
    case 'delete_automation': {
      const id = strField(args, 'id') ?? '(unknown)'
      const projects = foldersForAutomationId(id) ?? []
      const prompt =
        `Permanently delete automation ${id}, which runs in:\n${projects.map((f) => `  ${f}`).join('\n')}\n\n` +
        `This removes its definition and its run history in every project for good, and stops any run going — there is no undo. Disable it instead (update_automation) if you might want it back.`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    case 'start_worker':
    case 'finish_worker':
      return { ...(await workerConfirm(op, args, folder)), nonDefaultFlags: [], commands: [] }
    case 'delete_worker': {
      // T316: unlike update_worker (silent-allowed), this verb ALWAYS reaches
      // this confirm — the only safety net before an irreversible delete that
      // also drops the worker's run history and kills a live tick.
      const id = strField(args, 'id') ?? '(unknown)'
      const job = workerEngine()?.get(id)
      if (job) {
        return {
          prompt: `End worker ${id} ("${job.goal}") in:\n  ${folder}\n\nIt is not woken again, and this cannot be undone. Its session and transcript stay, and nothing on GitHub or in git changes.`,
          permissionMode: 'default',
          nonDefaultFlags: [],
          commands: []
        }
      }
      const prompt =
        `Permanently delete automation ${id} in:\n  ${folder}\n\n` +
        `This removes its definition and run history for good, and stops a live tick if one is running — there is no undo. Disable it instead (update_worker) if you might want it back.`
      return { prompt, permissionMode: 'default', nonDefaultFlags: [], commands: [] }
    }
    default:
      return {
        prompt: `MCP agent requests "${op}"${folder ? ` in ${folder}` : ''}`,
        permissionMode: 'default',
        nonDefaultFlags: [],
        commands: []
      }
  }
}

// ---- T93: durable "always allow this verb here" (settings.local.json) --------

/** Absolute path to a folder's `.claude/settings.local.json`. */
function settingsLocalPath(folder: string): string {
  return path.join(folder, '.claude', 'settings.local.json')
}

/** Read + parse a folder's `settings.local.json`, or `undefined` if missing/corrupt. */
async function readSettingsLocal(folder: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(settingsLocalPath(folder), 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Persist a durable `mcp__harnu__<verb>` allow rule into the folder's
 * `.claude/settings.local.json` (read-merge-write, dedup, preserve unrelated keys),
 * creating the `.claude` dir if missing. Best-effort: a write failure logs and is
 * swallowed — it never fails the mutation the operator already allowed. Guarded to
 * the allowable verbs so `plan_mission` can never be durably auto-allowed.
 */
async function persistVerbAllowRule(folder: string, def: McpToolDef): Promise<void> {
  if (!folder || !def.alwaysAllowable) return
  try {
    const merged = mergeVerbAllowRule(await readSettingsLocal(folder), verbAllowRule(def.op))
    await fs.mkdir(path.dirname(settingsLocalPath(folder)), { recursive: true })
    await fs.writeFile(settingsLocalPath(folder), JSON.stringify(merged, null, 2) + '\n', 'utf8')
  } catch (err) {
    console.error('[mcp] persist always-allow rule failed:', err)
  }
}

/** Whether the folder's `settings.local.json` durably allows Harnu verb `op` (T93). */
async function folderSettingsAllowsVerb(folder: string, op: McpOp): Promise<boolean> {
  return settingsAllowsVerb(await readSettingsLocal(folder), op)
}

/**
 * The single composition point: gate one inbound tool call through the cores in
 * the mandated order (audit → permission → confirm-for-mutations → actuate),
 * then disclose / actuate / deny accordingly. Every exit is audited.
 */

/** Whether the worker a `start_worker` answer names is over, so replaying the answer starts nothing. */
function startedWorkerEnded(result: CallToolResult | undefined): boolean {
  const first = result?.content[0]
  const engine = workerEngine()
  if (!engine || first?.type !== 'text') return false
  const { workerId } = JSON.parse(first.text) as { workerId?: string }
  return !!workerId && (engine.get(workerId)?.state ?? 'finished') === 'finished'
}

/** A remembered `browser_open` answer whose pane or tab is gone (closed by the agent or the operator). */
function namesClosedPage(result: CallToolResult | undefined): boolean {
  const first = result?.content[0]
  if (first?.type !== 'text') return false
  try {
    const { paneId, tabId } = asRecord(JSON.parse(first.text))
    if (typeof paneId !== 'string') return false
    const pane = browserRegistry.get(paneId)
    return !pane || (typeof tabId === 'string' && !pane.tabs.some((t) => t.tabId === tabId))
  } catch {
    return false
  }
}

/** A remembered answer whose artifact was removed since: it would hand out an id that names nothing. */
async function namesRemovedArtifact(
  folder: string,
  result: CallToolResult | undefined
): Promise<boolean> {
  const first = result?.content[0]
  if (first?.type !== 'text') return false
  try {
    const { artifactId } = asRecord(JSON.parse(first.text))
    if (typeof artifactId !== 'string') return false
    const records = await createArtifactStore(folder).read()
    return !records.some((record) => record.id === artifactId)
  } catch {
    return false
  }
}

/**
 * T120: the ONE call site that runs a tool's actuation — `def.handler`, wired
 * onto every entry of {@link WIRED_TOOLS} by `tool-handlers.ts`. Replaces the
 * old `runRead`/`runMutation` op-name switches: every dispatch path below
 * (read, grant-allow, silent-allow, inherit-once, settings-local always-allow,
 * confirm-allow) now funnels through this one function.
 *
 * T123 W5 (AC12/AC13): the handler promise is raced against
 * {@link TOOL_CALL_DEADLINE_MS}. A trip returns a structured `TOOL_TIMEOUT`
 * error and audits the timeout instead of leaving the caller hanging — this
 * is the ONE place a deadline needs wiring precisely because it is the ONE
 * call site for `def.handler` (see the T120 note above). Node cannot cancel
 * `def.handler`'s own in-flight work, but once this function returns,
 * `handleToolCall`'s `folders`/`policy` locals and this function's own `ctx`
 * go out of scope — nothing on the server's side keeps holding them past the
 * deadline.
 *
 * BUG-33 (§3.1/§3.2/§3.3): a call that trips the deadline may still complete
 * its mutation after the caller already got `TOOL_TIMEOUT` and retried — this
 * function is ALSO where that gets reconciled:
 *  - A mutating call derives a stable `callId` (idempotency-registry.ts) and
 *    consults the registry BEFORE actuating. A retry that lands while the
 *    original is still in flight, or after it already applied, replays the
 *    recorded outcome instead of running `def.handler` a second time (AC1) —
 *    this happens before the grant-allow branch's `reserve`, so a deduped
 *    retry never spends a second budget unit. A retry of a call that
 *    genuinely FAILED does not dedupe (BUG-57) — it re-actuates like a fresh
 *    call, audited distinctly (`verdict: 're-actuate-after-failure'`) from a
 *    `duplicate-replay` so the trail shows a real second attempt, not a
 *    cache hit.
 *  - The synthetic timeout record and the handler's eventual late-completion
 *    record are stamped with the SAME `callId` (AC2).
 *  - A mutable `deadlineFlag` is threaded into the handler's `ctx` so a
 *    verb whose shape allows it can check "did the response already go out?"
 *    before its own final commit step (AC5 — see tool-handlers.ts /
 *    create-session-core.ts).
 *  - A timed-out mutation writes a distinct timeout audit entry instead
 *    of the success entry it would otherwise never reach (AC4).
 */
export async function actuate(
  def: McpToolDef,
  args: Record<string, unknown>,
  ctx: ToolHandlerCtx
): Promise<CallToolResult> {
  if (!def.handler) return errorResult('NO_HANDLER')
  // BUG-296: a step's session is born attached, even when it calls before its dispatch bound it.
  const proven = callerOfCall.getStore()
  if (proven?.kind === 'scoped' && proven.scope.role !== 'observer') {
    await ensureScopedAttached(proven.scope)
  }

  // Reads never mutate, so they never derive a callId and skip the registry
  // entirely — dedup only ever applies to a MUTATING verb's retry.
  // T474: a verb whose effect is "make another one" (`spawn_terminal`) opts out — a replay
  // would hand back the ACK of a terminal that may be long dead.
  const callId = callIdFor(def, ctx.folder, args, openerOfCall.getStore())
  if (callId) {
    // Peek BEFORE beginCall — beginCall re-arms a live 'failed' entry to
    // 'in-flight' as a side effect, so the "this is a retry-after-failure"
    // signal only exists to read right now.
    const retriedAfterFailure = wasRecentlyFailed(callId)
    let existing = beginCall(callId)
    // Automations P6: once the worker it started has finished, the same words start another one.
    if (
      def.op === 'start_worker' &&
      existing?.status === 'applied' &&
      startedWorkerEnded(existing.result)
    ) {
      completeCall(callId, 'failed', existing.result!)
      existing = beginCall(callId)
    }
    // A pane or tab remembered as opened may be closed since: its answer would hand out a dead id.
    if (existing && def.op === 'browser_open' && namesClosedPage(existing.result)) {
      forgetCall(callId)
      existing = beginCall(callId)
    }
    // Nor is an answer that names an artifact removed since: the call acts again.
    if (existing?.status === 'applied') {
      if (await namesRemovedArtifact(ctx.folder, existing.result)) {
        // An identical call may have acted while the store was read: only the stale answer is dropped.
        const current = beginCall(callId)
        if (current?.result === existing.result) {
          forgetCall(callId)
          existing = beginCall(callId)
        } else existing = current
      }
    }
    if (existing) {
      // Only 'in-flight' and 'applied' land here now — 'failed' never blocks.
      appendAudit({
        ts: Date.now(),
        tool: def.name,
        folder: ctx.folder,
        verdict: existing.status === 'in-flight' ? 'duplicate-in-flight' : 'duplicate-replay',
        disclosedPayloadSummary: 'none',
        result: existing.status,
        callId
      })
      auditPersister.schedule()
      return existing.status === 'in-flight'
        ? errorResult('CALL_IN_FLIGHT')
        : (existing.result ?? errorResult('CALL_ALREADY_APPLIED'))
    }
    if (retriedAfterFailure) {
      appendAudit({
        ts: Date.now(),
        tool: def.name,
        folder: ctx.folder,
        verdict: 're-actuate-after-failure',
        disclosedPayloadSummary: 'none',
        result: 'retrying',
        callId
      })
      auditPersister.schedule()
    }
  }

  const deadlineFlag = createDeadlineFlag()
  const caller = callerOfCall.getStore()
  const openerSessionId = openerOfCall.getStore()
  const work = def.handler(args, {
    ...ctx,
    deadlineFlag,
    ...(caller ? { caller } : {}),
    ...(openerSessionId ? { openerSessionId } : {})
  })
  const raced = await withDeadline(
    work,
    TOOL_CALL_DEADLINE_MS,
    setTimeout,
    clearTimeout,
    deadlineFlag
  )
  if (raced.timedOut) {
    // The response already timed out; trace the late settlement instead of
    // letting it vanish silently, and reconcile the idempotency registry so a
    // retry that lands after this settles gets the real outcome (AC1/AC2).
    // Captures only the tool name/folder — never args/ctx (no scope retention).
    const tool = def.name
    const folder = ctx.folder
    // `callId` is the idempotency handle, NOT the "this is a mutation" signal: a verb that opts
    // out of replay (`replayable: false`) has no callId but still owes its late-completion trail.
    const mutates = def.mutates
    work
      .then((value) => {
        if (!mutates) return
        const ok = ackIsSuccess(value)
        if (callId) completeCall(callId, ok ? 'applied' : 'failed', value)
        appendAudit({
          ts: Date.now(),
          tool,
          folder,
          verdict: 'late-completion',
          disclosedPayloadSummary: 'none',
          result: ok ? 'ok' : 'error',
          callId
        })
        auditPersister.schedule()
      })
      .catch((e) => {
        console.debug(`[mcp] ${tool} rejected after TOOL_TIMEOUT:`, e)
        if (!mutates) return
        const failResult = errorResult(`late failure: ${(e as Error).message}`)
        if (callId) completeCall(callId, 'failed', failResult)
        appendAudit({
          ts: Date.now(),
          tool,
          folder,
          verdict: 'late-completion',
          disclosedPayloadSummary: 'none',
          result: 'error',
          callId
        })
        auditPersister.schedule()
      })
    appendAudit({
      ts: Date.now(),
      tool: def.name,
      folder: ctx.folder,
      verdict: 'timeout',
      disclosedPayloadSummary: 'none',
      result: 'TOOL_TIMEOUT',
      callId
    })
    auditPersister.schedule()
    return errorResult('TOOL_TIMEOUT')
  }
  if (callId) completeCall(callId, ackIsSuccess(raced.value) ? 'applied' : 'failed', raced.value)
  return raced.value
}

/** The acting browser verbs that queue behind each other per pane (spec §6.4). */
const QUEUED_BROWSER_OPS: ReadonlySet<string> = new Set([
  'browser_eval',
  'browser_click',
  'browser_type',
  'browser_fill',
  'browser_press',
  'browser_emulate',
  'browser_upload',
  'browser_download'
])

/** `update_worker` on a worker: everything it changes, verbatim. */
function updateWorkerJobPrompt(
  goal: string,
  id: string,
  folder: string | undefined,
  set: Record<string, unknown>
): string {
  const next = strField(set, 'goal')
  const brief = strField(set, 'brief')
  return [
    `Change worker ${id} ("${goal}") in:\n  ${folder}\n\nIt works on its own until it ends. Fields changing: ${Object.keys(set).join(', ')}.`,
    next !== undefined ? `New goal: ${next}` : '',
    brief !== undefined ? `New brief:\n\n${brief}` : '',
    set.wakes !== undefined ? `New wakes: ${JSON.stringify(set.wakes)}` : '',
    set.limits !== undefined ? `New limits: ${JSON.stringify(set.limits)}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The verbs whose gate judges every project of an automation (Automations P3 S-6). */
const AUTOMATION_GATED_OPS: ReadonlySet<McpOp> = new Set<McpOp>([
  'update_worker',
  'delete_worker',
  'create_automation',
  'update_automation',
  'delete_automation'
])

/**
 * Every folder an automation verb reaches: the call's own `folders` on create; by id, the folders
 * the automation already has plus any `set.folders` adds. `undefined` for an unknown id, so the
 * gate fails closed.
 */
function automationGateFolders(op: McpOp, args: Record<string, unknown>): string[] | undefined {
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  if (op === 'create_automation') {
    const folders = strings(args.folders)
    return folders.length > 0 ? folders : undefined
  }
  // Automations P6: the two verbs that also take a worker's id are judged on the worker's folder.
  if (op === 'update_worker' || op === 'delete_worker') {
    const job = workerEngine()?.get(strField(args, 'id') ?? '')
    if (job) return [job.folder]
  }
  const existing = foldersForAutomationId(strField(args, 'id') ?? '')
  if (!existing) return undefined
  const added = op === 'update_automation' ? strings(asRecord(args.set).folders) : []
  return [...new Set([...existing, ...added])]
}

/** The first of `folders` the operator blocked (judged on its real path), else the first one. */
async function blockedOrFirst(
  folders: readonly string[],
  denyFolders: readonly string[]
): Promise<string | undefined> {
  const home = os.homedir()
  const real = await realPathLookup(folders, home)
  return folders.find((f) => isFolderDenied(real(f), denyFolders, home)) ?? folders[0]
}

/**
 * The whole per-call pipeline: policy snapshot → gate folder → plan → audit → actuate/confirm.
 * Exported so a test can drive a verb through the REAL gate (the gate-folder resolution above
 * `planToolCall` is where a read of a blocked folder is stopped).
 */
export async function handleToolCall(
  def: McpToolDef,
  rawArgs: unknown,
  caller?: McpCaller,
  provenSessionId?: string
): Promise<CallToolResult> {
  // T545 C3: `claude:<uuid>` reads as the bare UUID in every session-id argument, before any gate,
  // queue or handler sees it (a qualified id is naming, not authentication: ADR-0013).
  let args = canonicalizeSessionIdArgs(asRecord(rawArgs))
  // Missions v4 S-25: a session Harnu spawned is judged the same way, before anything else: the verb
  // is in its role, the folder, mission and step are its own, and the arguments it runs with are the
  // scope's (a step it left out is its own). Its session id is the credential's, never an argument.
  if (caller?.kind === 'scoped') {
    const judged = scopeCallRefusal({
      op: def.op,
      args,
      scope: caller.scope,
      lookups: {
        paneFolder: (id) => browserRegistry.get(id)?.folder,
        terminalFolder: (id) => terminalRegistry.get(id)?.folder
      }
    })
    if (!judged.ok) return errorResult(judged.error)
    args = judged.args
  }
  // T482 F1: a send's place in its terminal's line is decided HERE, synchronously, before the
  // first `await` of the pipeline (prefs, project file, folder scan). Taken later, two sends could
  // swap order depending on which one's I/O finished first.
  const sendTerminalId = def.op === 'send_terminal' ? strField(args, 'terminalId') : undefined
  if (sendTerminalId) terminalWriteQueue.reserve(args, sendTerminalId)
  // T571 (spec §6.4): the same for an acting browser verb and its pane's line.
  const browserPaneId = QUEUED_BROWSER_OPS.has(def.op) ? strField(args, 'paneId') : undefined
  if (browserPaneId) browserWriteQueue.reserve(args, browserPaneId)
  try {
    // T90: a board or memory write on a run credential is the run's own, so it never restarts the
    // automation that ran it: the call runs inside an interval of that run in the run ledger.
    const run =
      caller?.kind === 'run' && RUN_LEDGER_VERBS.has(def.op)
        ? `run:${caller.scope.sessionId}`
        : undefined
    // An automation run and a worker already hold a credential of their own: the opener is the
    // session it names.
    const opener =
      caller?.kind === 'run' || caller?.kind === 'worker'
        ? canonicalSessionId(caller.scope.sessionId)
        : provenSessionId
    return await openerOfCall.run(opener, () =>
      caller
        ? callerOfCall.run(caller, () => withRunInterval(run, () => runToolCall(def, args)))
        : runToolCall(def, args)
    )
  } finally {
    browserWriteQueue.drop(args)
    // A call that never reached the handler (refused, parked for a confirm) must not hold the
    // sends behind it. A no-op once the handler claimed the place.
    terminalWriteQueue.drop(args)
  }
}

/** T90: the verbs that write a card or memory file, which a card or file trigger can see. */
const RUN_LEDGER_VERBS: ReadonlySet<string> = new Set([
  'create_card',
  'update_card',
  'move_card',
  'archive_card',
  'memory_append',
  'submit_manifest'
])

async function runToolCall(
  def: McpToolDef,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const now = Date.now()

  // T63/BUG-10: validate + normalize create_session's bootOverride at the border,
  // BEFORE the gate parks a confirm or dispatches — a schema-shape check precedes
  // authorization. A JSON-string form is parsed tolerantly (so `'{"model":"sonnet"}'`
  // still applies); a bad shape / forbidden key returns a structured
  // INVALID_BOOT_OVERRIDE steer instead of the old silent drop (agent asked for
  // sonnet, operator's global opus launched, no error, no echo). Normalizing to
  // the canonical object here means the disclosure + actuation read the SAME
  // validated value. (buildPlanInput drops bootOverride before the gate's
  // validator, so this is the only place it is checked.)
  if (def.op === 'create_session') {
    const parsedBoot = parseAgentBootOverride(args.bootOverride)
    if (!parsedBoot.ok) return invalidBootOverrideError(parsedBoot.reason)
    if (Object.keys(parsedBoot.value).length > 0) args.bootOverride = parsedBoot.value
    else delete args.bootOverride
  }

  // Assemble the live policy snapshot: kill switch + the `ask` friction opt-in +
  // the pinned folders' BLOCK flags + scanned roots. There is no allowlist to
  // assemble any more — a folder is reachable unless the operator blocked it.
  const enabled = await readMcpEnabled()
  const ask = await readMcpAsk()
  const projectsFile = await readUserProjects()
  const folders = await scanFolders()
  const policy = assemblePolicy(
    { serverEnabled: enabled, ask },
    projectsFile.projects.map((p) => ({ path: p.path, agentDenied: p.agentDenied === true })),
    folders.map((f) => f.path)
  )

  // Resolve the target folder for the gate. A get_session call carries only an
  // id, so its owning folder is resolved from the scan (else the transcript gate
  // fails CLOSED with FOLDER_NOT_ALLOWED).
  let gateFolder = strField(args, 'folder')
  let terminal: TerminalGateState | undefined
  let browser: BrowserGateInput | undefined
  if (def.op === 'get_session') {
    gateFolder = findSessionFolder(folders, strField(args, 'sessionId') ?? '')
  } else if (
    def.op === 'message_session' ||
    def.op === 'orchestrator_arm' ||
    def.op === 'orchestrator_disarm'
  ) {
    // T215 §2.5/§3.6: the RECIPIENT's folder is the gate anchor — the risk is
    // what a message causes in the recipient's working tree, not where the
    // (unidentifiable) sender sits. Unlike `get_session` this consults the
    // in-flight registries too, so a live born-synthetic recipient is
    // reachable instead of dying as FOLDER_NOT_ALLOWED.
    //
    // T309 (ADR-0013): `orchestrator_arm`/`orchestrator_disarm` target a
    // session the SAME way `message_session` targets a recipient — the TARGET's
    // owning folder is the anchor, never a caller-supplied one.
    gateFolder = resolveSessionGateFolder(folders, strField(args, 'sessionId') ?? '')
  } else if (def.op === 'read_terminal' || def.op === 'send_terminal') {
    // T474 B3/B4/B5: the verb carries only a `terminalId`, so the gate anchor is the terminal's OWN
    // folder, from the registry, and its access state is resolved HERE so `planToolCall` can
    // refuse at plan level (spec §6.2). An unknown id leaves the folder undefined and resolves
    // to a state the gate answers `TERMINAL_NOT_FOUND`.
    const resolved = await resolveTerminalGate(strField(args, 'terminalId') ?? '', projectsFile)
    gateFolder = resolved.rec?.folder
    terminal = resolved.state
  } else if (isBrowserOp(def.op)) {
    // T564 U1: the pane-addressed browser verbs carry only a `paneId`, so the gate anchor is the pane's
    // OWN folder, from the registry, and its access state is resolved HERE so `planToolCall` can refuse at
    // plan level (spec §6.3). `browser_open` and `browser_list` carry a `folder` of their own and address
    // no pane; they still need the kill-switch, which rides in the same state.
    const resolved = await resolveBrowserGate(
      def.op === 'browser_open' || def.op === 'browser_list' ? undefined : strField(args, 'paneId'),
      projectsFile,
      strField(args, 'folder'),
      def.op,
      // The tab the call names (browser-tabs S-6): its view and origin are what the tier and the lease are judged on.
      strField(args, 'tabId')
    )
    if (def.op !== 'browser_open' && def.op !== 'browser_list') gateFolder = resolved.folder
    browser = resolved.input
  } else if (def.op === 'finish_worker') {
    // Automations P6: the call names only its worker, so the gate anchor is the job's folder. An
    // unknown id leaves the caller's own, so the handler can answer NOT_A_CONFIRM_WORKER.
    const caller = callerOfCall.getStore()
    gateFolder =
      workerEngine()?.get(strField(args, 'workerId') ?? '')?.folder ??
      (caller?.kind === 'worker' ? caller.scope.folder : undefined)
  } else if (AUTOMATION_GATED_OPS.has(def.op)) {
    // T316: same reasoning as the block above, applied to a worker instead of
    // a session — the verb carries only `id`, so the gate anchor is the
    // worker's OWN folder, resolved from the Scheduler's store. An unknown id
    // resolves to `undefined` and fails CLOSED (FOLDER_NOT_ALLOWED), the same
    // as an unknown sessionId does for get_session/message_session.
    //
    // Automations P3 S-6: an automation runs in up to 20 projects, and the gate judges every one
    // (PRD §5.10 rule 7): on create each of `folders`, by id every folder it already has plus any
    // `set.folders` adds. The anchor is the first BLOCKED one, so the plan refuses the whole call
    // naming it, or the first project when none is.
    const projects = automationGateFolders(def.op, args)
    gateFolder = projects && (await blockedOrFirst(projects, policy.denyFolders ?? []))
  }

  // The gate judges a folder on its real path (a symlinked spelling of a known folder is inside
  // it); `realPathLookup` reads it here so `planToolCall` stays pure.
  const realFolder = await realPathLookup(
    [
      gateFolder,
      strField(args, 'folder'),
      strField(args, 'repoPath'),
      strField(args, 'worktreePath')
    ],
    os.homedir()
  )
  const plan = planToolCall({
    tool: def.name,
    input: buildPlanInput(def.op, args, gateFolder),
    policy,
    now,
    grants: snapshotGrants(), // T44 S5: live mission grants may auto-allow in scope
    inheritOnce: snapshotInheritOnce(), // T72: worktrees allowed "Only this" this session
    homeDir: os.homedir(),
    ...(terminal ? { terminal } : {}), // T474 B4: the terminal a terminal verb addresses
    ...(browser ? { browser } : {}), // T564 U1: the browser pane a browser verb addresses
    realFolder
  })
  appendAudit(plan.auditRecord)
  auditPersister.schedule()
  // A send that is not going ahead now (denied, or waiting on the operator) has no place in line.
  if (!plan.shouldDispatch) {
    terminalWriteQueue.drop(args)
    browserWriteQueue.drop(args)
  }

  // Reads: dispatch-on-allow. A dispatched MUTATION (grant-allowed T44 S5, or
  // inherit-once-allowed T72) is handled by the branches below, so gate this on the
  // read classification — reads are the only `!mutates` dispatch.
  if (plan.shouldDispatch && !def.mutates) {
    return await actuate(def, args, {
      folder: gateFolder ?? '',
      folders,
      denyFolders: policy.denyFolders ?? [],
      bridge: deps?.bridge
    })
  }

  // T44 S5: a grant-allowed mutation. Reserve one unit of budget ATOMICALLY;
  // actuate (spend committed only on success). A lost race
  // (exhausted/expired) or a failed actuation escalates to the human park.
  if (plan.shouldDispatch && plan.grantAllow) {
    const { grantId } = plan.grantAllow
    const folder = gateFolder ?? ''
    if (reserve(grantId)) {
      // T77c: snapshot the mission's remaining budget SYNCHRONOUSLY — right after the
      // atomic reserve and before any await — so the ACK echoes THIS action's own
      // spend and no concurrent reserve can shift the figure under us.
      const grantBudgetRemaining = remainingFor(grantId)
      try {
        const res = await actuate(def, args, {
          folder,
          folders,
          denyFolders: policy.denyFolders ?? [],
          bridge: deps?.bridge
        })
        // This card (AC2/ADR-0003): refund on ANY non-success outcome, not only a
        // throw. A handler that resolves with `ok:false` (e.g. create_session's
        // spawn never materialized) previously spent the budget unit regardless —
        // a phantom session burned a real approval. `ackIsSuccess` is the same
        // predicate a handler uses to shape its own ACK, so "the action happened"
        // can never drift between the two.
        if (!ackIsSuccess(res)) {
          release(grantId)
          return res
        }
        // D3: a worktree the mission just created joins its scope.
        if (def.op === 'create_worktree') {
          const p = resultPayload(res) as { path?: unknown } | undefined
          if (p && typeof p.path === 'string') addDynamicFolder(grantId, p.path)
        }
        // T77c: echo the mission's grantId + remaining budget in the SUCCESS ACK so
        // the agent knows how much of the grant is left (mission proprioception) —
        // an error/non-ACK result passes through untouched (augment returns it by ref).
        const payload = resultPayload(res)
        const merged = augmentAckWithGrant(payload, { grantId, grantBudgetRemaining })
        // Only the JSON block is rewritten: what travels beside it (a board's picture) stays.
        return merged === payload
          ? res
          : { ...res, content: [...textResult(merged).content, ...res.content.slice(1)] }
      } catch (e) {
        release(grantId) // refund — spend commits only on success
        return errorResult(`grant actuation failed: ${(e as Error).message}`)
      }
    }
    // Reserve lost the race (budget/TTL gone) → escalate to a human park (inv. 6).
    return parkMutationConfirm(def, args, folder)
  }

  // T474 B6: a send that the operator's write lease let through (the ask-mode path — in free mode
  // the silent-allow branch below carries a leased send and the audit row says `LEASE` too).
  // Actuate directly: no budget (this is not a grant) and no confirm (the earlier Allow created
  // the lease). It must be its own branch — an `allow` carrying none of the other markers would
  // fall through to `steerError`.
  if (plan.shouldDispatch && plan.leaseAllow) {
    const folder = gateFolder ?? ''
    const res = await actuate(def, args, {
      folder,
      folders,
      denyFolders: policy.denyFolders ?? [],
      bridge: deps?.bridge,
      // The handler re-checks the lease right before it writes, whatever the terminal's origin.
      opts: { viaLease: true }
    })
    return res
  }

  // T571 (spec §7.1): a browser call that the operator's lease let through in `ask` mode (in free mode the
  // silent-allow branch below carries a leased call and the audit row says `LEASE` too). Actuate directly: no
  // budget (this is not a grant) and no confirm (the earlier Allow created the lease).
  if (plan.shouldDispatch && plan.browserLeaseAllow) {
    const folder = gateFolder ?? ''
    const res = await actuate(def, args, {
      folder,
      folders,
      denyFolders: policy.denyFolders ?? [],
      bridge: deps?.bridge
    })
    return res
  }

  // T84/T96: a `silentAllowInAgentFolder` verb (open_file's read-only viewer, a
  // board verb's `.md` write) in an agent-allowed folder — silent allow (no
  // per-call confirm; the folder allowlist already permits strictly stronger
  // mutations). The MCP audit records the action under the folder's standing consent.
  if (plan.shouldDispatch && plan.silentAllowInAgentFolder) {
    const folder = gateFolder ?? ''
    const res = await actuate(def, args, {
      folder,
      folders,
      denyFolders: policy.denyFolders ?? [],
      bridge: deps?.bridge
    })
    return res
  }

  // T72: an inherit-once-allowed mutation ("Only this" earlier this app session).
  // Actuate directly — no budget, no confirm: the prior Allow already authorized
  // this worktree for the session (covers the intra-worktree fan-out). Reached only
  // under the plan's deny+FOLDER_NOT_ALLOWED hardening, never above the kill switch.
  if (plan.shouldDispatch && plan.inheritOnceAllow) {
    return await actuate(def, args, {
      folder: gateFolder ?? '',
      folders,
      denyFolders: policy.denyFolders ?? [],
      bridge: deps?.bridge
    })
  }

  // T93: a durable "always allow this verb here" the operator persisted earlier.
  // Honor the folder's `.claude/settings.local.json` (adopting CC's native
  // permission persistence) so the verb runs WITHOUT re-confirming. Scoped tightly:
  // only for the allowable verbs (excludes plan_mission), only on the normal
  // allowed-folder confirm (NOT the T72 discovery path, whose worktree isn't directly
  // allowlisted), and only when the pure gate already wanted a confirm (so it can
  // only ever downgrade confirm→allow inside an allowed folder, never widen it).
  if (
    plan.shouldConfirm &&
    !plan.inheritDiscovery &&
    gateFolder &&
    def.alwaysAllowable &&
    (await folderSettingsAllowsVerb(gateFolder, def.op))
  ) {
    const res = await actuate(def, args, {
      folder: gateFolder,
      folders,
      denyFolders: policy.denyFolders ?? [],
      bridge: deps?.bridge
    })
    return res
  }

  // Mutations needing a human: park the fail-closed confirm (T44 S4 — async). T72:
  // a discovery confirm carries `inheritDiscovery` so the park builds the contextual
  // disclosure and actuates the operator's scope choice.
  if (plan.shouldConfirm) {
    return parkMutationConfirm(
      def,
      args,
      gateFolder ?? '',
      plan.inheritDiscovery,
      plan.browserLeaseConfirm
    )
  }

  // Denied / malformed / unknown-tool: already audited above. Gate denials with
  // an actionable affordance steer the agent (T44 S1); the rest stay bare.
  return steerError(plan.auditRecord.result, gateFolder)
}

/**
 * The S4 async confirm/park path for a mutation that needs a human (a base
 * `confirm`, or a grant escalation/lost-race). Focused-modal fast path when
 * answered within the window; otherwise parks in the Approval Inbox and returns a
 * pending handle (the human's Allow actuates it). Fail-closed on every non-allow.
 */
async function parkMutationConfirm(
  def: McpToolDef,
  args: Record<string, unknown>,
  folder: string,
  /** T72: set when this is an inheritance-discovery confirm (see planToolCall). */
  inheritDiscovery?: { repoRoot: string; worktree: string },
  /** T571: set when this confirm is a browser LEASE confirm: an Allow performs nothing and grants the lease. */
  browserLease?: { paneId: string }
): Promise<CallToolResult> {
  if (!deps) return errorResult('NOT_READY')
  const disclosure: ConfirmDisclosure = await buildConfirmDisclosure(
    def.op,
    args,
    folder,
    inheritDiscovery
  )
  if (browserLease) disclosure.prompt = await browserLeasePrompt(def.op, args, folder)
  // T93: offer "always allow this verb here" for an allowable mutation (excludes
  // plan_mission) on the normal confirm path — NOT the T72 discovery variant, which
  // owns its own scope selector. The checkbox defaults unchecked for the dangerous
  // verbs. Independent of the T61/T72 offers, so it may co-render with them.
  if (!inheritDiscovery && def.alwaysAllowable) {
    disclosure.alwaysAllowOffer = true
    disclosure.alwaysAllowDefault = !def.dangerousAlwaysAllow
  }
  // T474 F1: which shell the operator is being asked about, fixed at the moment of asking.
  const parkedPtyId =
    def.op === 'send_terminal'
      ? terminalRegistry.get(strField(args, 'terminalId') ?? '')?.ptyId
      : undefined
  // T571: which view the operator is being asked about, fixed at the moment of asking.
  const parkedViewToken = browserLease
    ? getBrowserHost().viewToken(browserLease.paneId, strField(args, 'tabId'))
    : undefined
  const parked = deps.confirm.park(disclosure)

  // Immediate fail-closed (no operator surface / saturated) — nothing parked.
  if (parked.kind === 'denied') {
    auditConfirmDeny(def.name, folder, parked.outcome.reason)
    return errorResult(`denied (${parked.outcome.reason})`)
  }

  // T61: for a create_worktree allow, carry the operator's inherit-checkbox choice
  // (false = they unchecked "inherit agent control") to the actuator. createWorktree
  // still re-gates on the setting + parent-allowed, so this only ever REDUCES.
  // T104: for a submit_manifest allow, carry the SAME resolved disclosure rows
  // `parked` above (never re-read from disk) + the operator's checked-at-Allow
  // slugs, so the actuation can only ever stamp what was actually disclosed.
  const runOptsFor = (
    outcome: ConfirmOutcome
  ):
    | {
        worktreeInherit?: { optedOut: boolean }
        manifest?: {
          resolved: ManifestCardDisclosure[]
          selectedSlugs: string[]
          substrateOverrides: Record<string, string>
        }
      }
    | undefined => {
    if (def.op === 'create_worktree') {
      return { worktreeInherit: { optedOut: outcome.inheritWorktreeControl === false } }
    }
    if (def.op === 'submit_manifest') {
      return {
        manifest: {
          resolved: disclosure.manifestCards ?? [],
          selectedSlugs: outcome.manifestSelectedSlugs ?? [],
          substrateOverrides: outcome.manifestSubstrateOverrides ?? {}
        }
      }
    }
    return undefined
  }

  // The Allow actuation, shared by the inline + parked paths. T72: for a discovery
  // confirm, FIRST apply the operator's scope side-effect (persist opt-in + mark, or
  // register the once-allow), THEN actuate the mutation itself in the worktree. AC5:
  // an absent scope (a parked surface with no selector) defaults to 'once' — least
  // privilege; a surface that could not show the selector NEVER turns on the global
  // capability.
  // `save_artifact` writes on the Allow, and the operator can block a folder while the confirm waits: the
  // gate's judgement is made again, on the caller's folder and on the file's.
  const blockedSince = async (): Promise<{ denyFolders: string[]; blocked: boolean }> => {
    const projects = await readUserProjects()
    const { denyFolders = [] } = assemblePolicy(
      { serverEnabled: true, ask: true },
      projects.projects.map((p) => ({ path: p.path, agentDenied: p.agentDenied === true })),
      []
    )
    const judged = [folder, strField(args, 'path')].filter((p): p is string => !!p)
    const real = await realPathLookup(judged, os.homedir())
    return { denyFolders, blocked: judged.some((p) => isFolderDenied(real(p), denyFolders)) }
  }

  const actuateAllow = async (outcome: ConfirmOutcome): Promise<CallToolResult> => {
    // T474 B6 (spec §6.3): for a keystroke verb an Allow GRANTS the lease and never types the call
    // that asked — on the parked path that call may be minutes old, and its keys would land on
    // whatever the screen shows by then. The agent is told to look and send again.
    if (def.op === 'send_terminal') return grantTerminalLease(args, folder, parkedPtyId)
    // T571 (spec §7.1): for a browser lease row an Allow GRANTS the lease and never performs the call that asked.
    if (browserLease)
      return grantBrowserLease(def.op, args, folder, browserLease.paneId, parkedViewToken)
    const since = def.op === 'save_artifact' ? await blockedSince() : null
    if (since?.blocked) {
      auditConfirmDeny(def.name, folder, 'FOLDER_NOT_ALLOWED')
      return steerError('FOLDER_NOT_ALLOWED', folder)
    }
    if (inheritDiscovery) {
      await applyInheritDiscoveryScope(outcome.inheritScope ?? 'once', inheritDiscovery)
    }
    // T93: persist the durable "always allow this verb here" rule BEFORE actuating —
    // the operator's explicit durable intent shouldn't hinge on this one call
    // succeeding. Best-effort + guarded to the allowable verbs (persistVerbAllowRule).
    if (outcome.alwaysAllow === true) {
      await persistVerbAllowRule(folder, def)
    }
    return actuate(def, args, {
      folder,
      // The tab a saved artifact opens in is routed by the known folders, so this verb is actuated with them.
      folders: def.op === 'save_artifact' ? await scanFolders() : [],
      denyFolders: since?.denyFolders ?? [],
      bridge: deps?.bridge,
      opts: runOptsFor(outcome)
    })
  }

  // Race the human's answer against the inline window (focused-modal fast path).
  const raced = await raceSettle(parked.settled, CONFIRM_WINDOW_MS)
  if (raced !== 'PENDING') {
    if (raced.verdict !== 'allow') {
      auditConfirmDeny(def.name, folder, raced.reason)
      if (def.op === 'send_terminal' && raced.reason === 'RESPONDED') {
        return denyTerminalWrites(args, folder)
      }
      if (browserLease && raced.reason === 'RESPONDED') {
        return denyBrowserWrites(browserLease.paneId, folder)
      }
      return errorResult(`denied by operator (${raced.reason})`)
    }
    return actuateAllow(raced)
  }

  // Unanswered after the window: the confirm STAYS live (parked, no 30s deny —
  // BUG-5). Return a pending handle; actuate on the human's eventual Allow.
  stashApproval(parked.id, { status: 'pending', tool: def.name, folder, ts: Date.now() })
  void parked.settled.then(async (outcome) => {
    let mapped: ApprovalStatusResult
    let beside: CallToolResult['content'] = []
    if (outcome.verdict === 'allow') {
      try {
        const res = await actuateAllow(outcome)
        mapped = outcomeToStatus(outcome, resultPayload(res))
        beside = res.content.slice(1)
      } catch (e) {
        mapped = { status: 'denied', reason: `actuation failed: ${(e as Error).message}` }
        auditConfirmDeny(def.name, folder, 'ACTUATION_FAILED')
      }
    } else {
      mapped = outcomeToStatus(outcome)
      auditConfirmDeny(def.name, folder, outcome.reason)
      if (def.op === 'send_terminal' && outcome.reason === 'RESPONDED') {
        denyTerminalWrites(args, folder)
        mapped = { status: 'denied', reason: 'TERMINAL_WRITE_DENIED' }
      }
      if (browserLease && outcome.reason === 'RESPONDED') {
        denyBrowserWrites(browserLease.paneId, folder)
        mapped = { status: 'denied', reason: 'BROWSER_WRITE_DENIED' }
      }
    }
    stashApproval(parked.id, { ...mapped, beside, tool: def.name, folder, ts: Date.now() })
  })
  return textResult({
    status: 'pending',
    approvalId: parked.id,
    message:
      def.op === 'send_terminal'
        ? // Spec §6.3: the generic text promises the call will run, which is exactly what a
          // keystroke verb must never do after a delay.
          'Parked in the Approval Inbox. Nothing will be typed when they Allow — an Allow only grants typing in this terminal; you will then get TERMINAL_APPROVED_RESEND and must send again.'
        : browserLease
          ? 'Parked in the Approval Inbox. Nothing will be done when they Allow — an Allow only grants a lease on this pane; you will then get BROWSER_APPROVED_RESEND and must call again.'
          : 'Parked in the Approval Inbox — the operator was away. It will actuate when they Allow.',
    nextActions: [
      {
        do: `call get_approval({ approvalId: "${parked.id}" }) to poll the operator's decision`,
        why: 'the confirm resolves when the operator answers in the Approval Inbox'
      }
    ]
  })
}

/**
 * T474 B6: the operator Allowed typing into a terminal. Grant the lease and tell the agent to look
 * at the screen and send again — nothing is typed here. The state is judged again FIRST: the
 * confirm may have sat parked while the terminal ended, was disconnected, or its folder was
 * blocked, and an Allow must never mint a lease the gate would refuse (a lease that outlived a
 * block would come back to life when the folder is unblocked).
 */
async function grantTerminalLease(
  args: Record<string, unknown>,
  folder: string,
  parkedPtyId: string | undefined
): Promise<CallToolResult> {
  const terminalId = strField(args, 'terminalId') ?? ''
  const { rec, state } = await resolveTerminalGate(terminalId)
  const refusal = gateTerminalOp('send_terminal', state)
  if (refusal || !rec) return steerError(refusal ?? 'TERMINAL_NOT_FOUND', folder)
  // The operator answered about ONE shell. If the id now names a different process (a pane
  // restored under the same id), that Allow says nothing about the new one.
  if (parkedPtyId === undefined || rec.ptyId !== parkedPtyId) {
    return steerError('TERMINAL_EXITED', folder)
  }
  const denyFolders = (await readUserProjects()).projects
    .filter((p) => p.agentDenied === true)
    .map((p) => p.path)
  if (isFolderDenied(rec.folder, denyFolders, os.homedir())) {
    return steerError('FOLDER_NOT_ALLOWED', folder)
  }
  // Keyed by the folder's real path, the spelling the opt-in, the block and the folder removal
  // revoke under: a folder reached through a symlink must not keep a lease they cannot find.
  terminalLeases.grant(terminalId, await realFolderPath(rec.folder), rec.ptyId)
  appendAudit({
    ts: Date.now(),
    tool: 'send_terminal',
    folder,
    verdict: 'allow',
    disclosedPayloadSummary: 'none',
    result: `LEASE_GRANTED: ${auditField(terminalId)}`
  })
  auditPersister.schedule()
  const denial = shapeDenial('TERMINAL_APPROVED_RESEND', { folder })
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, ...denial }) }],
    isError: true
  }
}

/**
 * T571: the disclosure text of a browser lease confirm, built from the registry and the live page, never from the
 * agent's arguments. A `click` or `type` target is resolved to its role and name through the pane's own ref table.
 */
async function browserLeasePrompt(
  op: string,
  args: Record<string, unknown>,
  folder: string
): Promise<string> {
  const paneId = strField(args, 'paneId') ?? ''
  const tabId = strField(args, 'tabId')
  const rec = browserRegistry.get(paneId)
  const host = getBrowserHost()
  const live = host.info(paneId, tabId)
  const home = os.homedir()
  const tilde = (p: string): string =>
    p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p
  let target: { role: string; name: string } | null = null
  const ref = strField(args, 'ref')
  const readers = host.readers(paneId, tabId)
  if (ref && readers) {
    const r = readers.refs.resolve(ref)
    if (r.ok) {
      try {
        const res = (await host.cdp(
          paneId,
          'Accessibility.getPartialAXTree',
          { backendNodeId: r.backendNodeId, fetchRelatives: false },
          tabId
        )) as { nodes?: Array<{ role?: { value?: unknown }; name?: { value?: unknown } }> }
        const n = res.nodes?.[0]
        if (n) {
          target = {
            role: typeof n.role?.value === 'string' ? n.role.value : '',
            name: typeof n.name?.value === 'string' ? n.name.value : ''
          }
        }
      } catch {
        /* the pane is mid-navigation: the prompt names the ref instead */
      }
    }
  }
  return leaseConfirmPrompt({
    op,
    args,
    paneName: rec?.name ?? paneId,
    shortPaneId: paneId.slice(0, 10),
    openedBy: rec?.openedBy ?? 'operator',
    host: hostOf(live?.url ?? ''),
    originClass: classifyOrigin(live?.url ?? '', browserClassifyOptions(rec?.folder ?? folder)),
    folder: tilde(rec?.folder ?? folder),
    target,
    // The audit's own scrubber, so the confirm and the log never differ.
    scrub: (text) => scrubTerminalText(text, home)
  })
}

/**
 * T571 (spec §7.1): the operator Allowed driving a browser pane. Grant the lease and tell the agent to look at the
 * page and call again — nothing is done here. The state is judged again FIRST: the confirm may have sat parked
 * while the pane closed, was disconnected, or its folder was blocked, and an Allow must never mint a lease the
 * gate would refuse.
 */
async function grantBrowserLease(
  op: McpOp,
  args: Record<string, unknown>,
  folder: string,
  paneId: string,
  parkedViewToken: string | undefined
): Promise<CallToolResult> {
  const tabId = strField(args, 'tabId')
  const resolved = await resolveBrowserGate(paneId, undefined, undefined, op, tabId)
  const refusal =
    isBrowserOp(op) && resolved.input.pane
      ? gateBrowserOpDetailed(op, { ...resolved.input })
      : { reason: 'PANE_NOT_FOUND' as const }
  if (refusal) return steerError(refusal.reason, folder)
  const rec = browserRegistry.get(paneId)
  // The lease is for the view of the tab the call names (a lease is one slot per pane and follows that tab).
  const token = getBrowserHost().viewToken(paneId, tabId)
  // The operator answered about ONE view. If the id now names a different page (restored under the same id),
  // that Allow says nothing about the new one.
  if (!rec || token === undefined || parkedViewToken === undefined) {
    return steerError('PANE_NOT_FOUND', folder)
  }
  if (token.split('|')[0] !== parkedViewToken.split('|')[0])
    return steerError('PANE_NOT_FOUND', folder)
  // Same view, other site: the Allow was shown for the page the pane was on when it asked (spec §7.1, amended
  // 2026-10-22), and says nothing about this one.
  if (token !== parkedViewToken) return steerError('BROWSER_LEASE_ENDED', folder)
  const denyFolders = (await readUserProjects()).projects
    .filter((p) => p.agentDenied === true)
    .map((p) => p.path)
  if (isFolderDenied(rec.folder, denyFolders, os.homedir())) {
    return steerError('FOLDER_NOT_ALLOWED', folder)
  }
  // Keyed by the folder's real path, like a terminal lease (see `send_terminal` above).
  browserLeases.grant(paneId, await realFolderPath(rec.folder), token)
  appendAudit({
    ts: Date.now(),
    tool: op,
    folder,
    verdict: 'allow',
    disclosedPayloadSummary: 'none',
    result: `LEASE_GRANTED: ${auditField(paneId)}`
  })
  auditPersister.schedule()
  const denial = shapeDenial('BROWSER_APPROVED_RESEND', { folder })
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, ...denial }) }],
    isError: true
  }
}

/** T571: the operator Denied driving a browser pane — start the cooldown, refuse the call. */
function denyBrowserWrites(paneId: string, folder: string): CallToolResult {
  browserLeases.deny(paneId)
  return steerError('BROWSER_WRITE_DENIED', folder)
}

/** T474 B6: the operator Denied typing into a terminal — start the cooldown, refuse the call. */
function denyTerminalWrites(args: Record<string, unknown>, folder: string): CallToolResult {
  terminalLeases.deny(strField(args, 'terminalId') ?? '')
  return steerError('TERMINAL_WRITE_DENIED', folder)
}

/**
 * T72: apply the operator's inheritance-discovery scope choice, server-side, BEFORE
 * the mutation actuates. Two disjoint side effects (never gates the mutation itself —
 * the Allow already authorized it):
 *
 *  - `'always'` → persistent + revocable-in-block. Turn on the global opt-in AND mark
 *    THIS worktree with the birth marker. BOTH are required: `assemblePolicy` only
 *    honors a MARKED worktree, so flipping the global flag alone would NOT allow this
 *    unmarked worktree (the discovery scenario is opt-in-OFF → no marker) — the mark
 *    is load-bearing. The mark is scoped by prefix: revoking the repo drops it.
 *    D1 (locked): only the CURRENT worktree is marked — pre-existing sibling worktrees
 *    each get their own discovery confirm (per-worktree consent, smallest blast radius).
 *  - `'once'` → ephemeral, process-lifetime. Register the worktree in the in-memory
 *    inherit-once registry (covers the intra-worktree fan-out; gone on restart).
 */
async function applyInheritDiscoveryScope(
  scope: 'always' | 'once',
  d: { repoRoot: string; worktree: string }
): Promise<void> {
  if (scope === 'always') {
    await writeWorktreeInheritControl(true)
    await setUserProjectInheritAgentControl(d.worktree, true)
  } else {
    addInheritOnce(d.worktree)
  }
}

// ---- SDK server + transport wiring ------------------------------------------

/** Register every catalog tool on a fresh {@link McpServer}. Dispatches through {@link WIRED_TOOLS} — the `handler`-enriched array — never the raw `MCP_TOOLS`. */
function registerTools(server: McpServer, caller?: McpCaller, spawnId?: string): void {
  // Missions v4 S-25: a scoped session is offered the verbs of its role and no others, so the model
  // never sees (and never wastes a turn on) a verb the server would refuse.
  const offered = caller?.kind === 'scoped' ? new Set(SCOPED_VERBS[caller.scope.role]) : undefined
  for (const def of WIRED_TOOLS) {
    if (offered && !offered.has(def.op)) continue
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: def.inputSchema,
        // T93: opt a core verb out of `claude`'s default MCP-tool deferral so the
        // session sees it on turn 1 (no ToolSearch round-trip). The rest stay
        // deferred — the client reads this `_meta` key off the tools/list entry.
        ...(def.alwaysLoad ? { _meta: { 'anthropic/alwaysLoad': true } } : {})
      },
      (rawArgs: unknown): Promise<CallToolResult> =>
        // Resolved per call: the terminal's session changes while the connection lives.
        handleToolCall(def, rawArgs, caller, spawnId ? openerOfSpawn(spawnId) : undefined)
    )
  }
}

/** Open a fresh MCP session: a transport + a tool-registered server, connected. */
async function openSession(
  caller?: McpCaller,
  spawnId?: string
): Promise<StreamableHTTPServerTransport> {
  if (!TransportCtor || !McpServerCtor) throw new Error('mcp sdk not loaded')
  const transport: StreamableHTTPServerTransport = new TransportCtor({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sid: string) => {
      transports.set(sid, transport)
      transportCallers.set(sid, bindingKey(caller, spawnId))
    }
  })
  transport.onclose = (): void => {
    const sid = transport.sessionId
    if (sid) {
      transports.delete(sid)
      transportCallers.delete(sid)
    }
  }
  // T93: serve the compact self-awareness digest as InitializeResult.instructions.
  // `claude` auto-injects it as `## harnu` into the session context — the native
  // channel that reaches even sessions Harnu did NOT spawn (user-configured server),
  // where the T55 append-system-prompt prepend never runs. The T85 language line is
  // resolved from the live Settings locale at initialize time.
  const server = new McpServerCtor(
    { name: MCP_SERVER_NAME, version: '1' },
    { instructions: buildHarnuMcpInstructions(memoryLanguageLine(appLocale())) }
  )
  registerTools(server, caller, spawnId)
  await server.connect(transport)
  return transport
}

/** Parse a `Content-Length` header value to a number (or `undefined`). */
function contentLengthOf(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header
  if (raw === undefined) return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

/**
 * Read the request body (capped at {@link BODY_MAX} bytes) and JSON-parse it. The bytes are decoded once, at
 * the end: a character cut between two network chunks must arrive whole. Past the cap nothing more is kept or
 * read, and the answer does not wait for the rest.
 */
export function readBody(
  req: IncomingMessage
): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    const onData = (chunk: Buffer): void => {
      size += chunk.length
      if (size <= BODY_MAX) {
        chunks.push(chunk)
        return
      }
      req.off('data', onData)
      req.pause()
      chunks.length = 0
      resolve({ ok: false, status: 413 })
    }
    req.on('data', onData)
    req.on('end', () => {
      if (size === 0) return resolve({ ok: true, body: undefined })
      try {
        resolve({ ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      } catch {
        resolve({ ok: false, status: 400 })
      }
    })
    req.on('error', () => resolve({ ok: false, status: 400 }))
    // A connection dropped mid-body raises neither of the two on every Node.
    req.on('close', () => resolve({ ok: false, status: 400 }))
  })
}

/**
 * Who a verified credential says is calling. A run's (Automations P5 S-12) and a worker's (P6) are
 * their own kinds, which no step or observer check narrows: they hold every verb, and the verbs that
 * start or reach a session read them.
 */
export function callerOfScope(scope: Scope | null): McpCaller | undefined {
  if (!scope) return undefined
  if (isRunScope(scope)) return { kind: 'run', scope }
  if (isJobScope(scope)) return { kind: 'worker', scope }
  return { kind: 'scoped', scope }
}

/** The loopback request handler: guard → route to a (new or existing) transport. */
async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const auth = req.headers.authorization
  const presented = typeof auth === 'string' ? auth.replace(/^Bearer\s+/i, '') : ''
  // Missions v4 S-25: a session Harnu spawned presents `scp_<payload>.<mac>`, derived from the same
  // secret and checked the same way. What it proves is WHO is calling (the session id inside it) and
  // what that caller is bound to; both are enforced per call, not trusted from the arguments.
  const scope = presented ? verifyScopedBearer(token, presented) : null
  const caller = callerOfScope(scope)
  // ADR-0031: an ordinary session's own credential. It names the spawn and nothing else, so it is no
  // caller: the request is judged exactly as one with the shared credential. A terminal that ended
  // has no credential any more, so its bearer is refused below.
  const signed = presented && !scope ? verifySessionBearer(token, presented) : null
  const spawnId = signed && sessionSpawns.has(signed) ? signed : undefined
  const guard = parseMcpRequest({
    method: req.method,
    url: req.url,
    headers: caller || spawnId ? { ...req.headers, authorization: `Bearer ${token}` } : req.headers,
    token,
    contentLength: contentLengthOf(req.headers['content-length'])
  })
  if (!guard.ok) {
    res.writeHead(guard.status)
    res.end()
    return
  }

  const parsed = await readBody(req)
  if (!parsed.ok) {
    // An over-long body is left unread, so the connection cannot carry another request.
    res.writeHead(parsed.status, parsed.status === 413 ? { connection: 'close' } : {})
    res.end()
    return
  }
  const body = parsed.body

  const sidHeader = req.headers['mcp-session-id']
  const sessionId = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader
  let transport = sessionId ? transports.get(sessionId) : undefined
  // A session belongs to the caller that opened it: a scoped bearer on the main client's session id
  // (or the reverse) inherits nothing.
  if (
    transport &&
    sessionId &&
    (transportCallers.get(sessionId) ?? '') !== bindingKey(caller, spawnId)
  ) {
    res.writeHead(403)
    res.end()
    return
  }
  if (!transport) {
    if (!isInitializeRequestFn(body)) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'No valid session id' },
          id: null
        })
      )
      return
    }
    transport = await openSession(caller, spawnId)
  }
  await transport.handleRequest(req, res, body)
}

// ---- Start / stop -----------------------------------------------------------

/** Bind `server` to `port` (`0` for an OS-assigned ephemeral port); resolve the bound port. */
function listenOnce(server: Server, port: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      const addr = server.address()
      resolve(typeof addr === 'object' && addr ? addr.port : 0)
    })
  })
}

/**
 * Start the listener: read the persisted token (minting one on first run —
 * {@link readOrCreateToken}, ADR-0004 / BUG-35), attempt to re-bind the
 * previously stored port, write the config file AT the resolved port, then
 * flip `running` (the pty-provider gate) ONLY after all of that succeeds.
 * Idempotent — a no-op when already listening.
 */
async function start(): Promise<void> {
  if (httpServer) return
  const userDataDir = app.getPath('userData')
  token = await readOrCreateToken(userDataDir)
  // BUG-6: which sessions were started for a step, so a resume of one keeps its credential.
  await configureScopedSessionStore(userDataDir)
  const storedPort = await readStoredPort(userDataDir)
  const server = createServer((req, res) => {
    void handleHttp(req, res)
  })
  let fellBack = false
  let boundPort: number
  if (storedPort) {
    try {
      boundPort = await listenOnce(server, storedPort)
    } catch {
      // Stored port is taken (or any other bind error) — fall back to a fresh
      // ephemeral port (D2). A session spawned before this restart holds the
      // old port and is unavoidably orphaned; D3 discloses that rather than
      // failing silently.
      fellBack = true
      boundPort = await listenOnce(server, 0)
    }
  } else {
    boundPort = await listenOnce(server, 0)
  }
  listeningPort = boundPort
  noteMcpPort(boundPort)
  httpServer = server
  portFallbackWarning = fellBack
    ? `Stored MCP port ${storedPort} was unavailable — bound a new ephemeral port instead. Sessions spawned before this restart cannot reach the control server; resume them to reconnect.`
    : null
  if (fellBack) console.warn(`[mcp] ${portFallbackWarning}`)
  // Config is written AFTER the port is known but BEFORE `running` flips, so the
  // pty provider never injects a config the server isn't yet serving.
  await clearScopedConfigs()
  await writeConfigFile(listeningPort, token)
  await writeStore(userDataDir, { token, port: listeningPort })
  running = true
}

/**
 * Stop the listener: close every per-session transport (a plain `http` close
 * hangs on a live SSE stream), drop all keep-alive sockets, close the server,
 * and delete the config file. Lowers `running` FIRST so no spawn injects mid-stop.
 * Deliberately does NOT touch the token store (`<userData>/mcp-token.json`) —
 * only `harnu.mcp.json` is per-boot disposable; the persisted token/port must
 * survive so the next `start()` can reuse them (ADR-0004 / BUG-35).
 */
async function stop(): Promise<void> {
  running = false
  portFallbackWarning = null
  // Flush any debounced audit write before the listener closes so the tail of
  // the ring is never lost on disable/quit (T26).
  await auditPersister.flush()
  const all = [...transports.values()]
  transports.clear()
  for (const t of all) {
    try {
      await t.close()
    } catch {
      /* best-effort */
    }
  }
  if (httpServer) {
    const server = httpServer
    httpServer = null
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  listeningPort = 0
  noteMcpPort(0)
  await deleteConfigFile()
}

// ---- Registration + teardown ------------------------------------------------

/**
 * Construct and register the Harnu MCP server. Loads the SDK dynamically, wires
 * the pty `--mcp-config` provider, registers the `mcp:*` IPC, and starts the
 * listener ONLY when the persisted enable flag is `true` (OFF by default).
 *
 * @param _getWindow - reserved window resolver (the confirm + bridge shells own
 *   the renderer surface; the server itself needs no direct window handle today).
 * @param injected - the live command bridge + confirm gate.
 */
export async function registerMcpServer(
  _getWindow: () => BrowserWindow | null,
  injected: McpServerDeps
): Promise<void> {
  deps = injected

  // T44 S5: broadcast grant changes (create/spend/revoke/expire) so the UI's live
  // mission list stays current.
  setGrantChangeListener(() => {
    const win = _getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('mcp:grants:changed', listGrants())
  })

  // Dynamic SDK load (T1 spike): keeps the externalized-main bundle free of a
  // static require for `@modelcontextprotocol/sdk`.
  const mcpMod = await import('@modelcontextprotocol/sdk/server/mcp.js')
  const httpMod = await import('@modelcontextprotocol/sdk/server/streamableHttp.js')
  const typesMod = await import('@modelcontextprotocol/sdk/types.js')
  McpServerCtor = mcpMod.McpServer
  TransportCtor = httpMod.StreamableHTTPServerTransport
  isInitializeRequestFn = typesMod.isInitializeRequest

  await loadAudit()

  // T93: hydrate the auto-register cache so the sync pty provider reads a fresh
  // value from the first spawn (default ON until disk says otherwise).
  autoRegisterEnabled = await readMcpAutoRegister()

  // The pty provider injects `--mcp-config` + `--allowedTools mcp__harnu,mcp__capy` ONLY while
  // truly listening, the operator has not opted out of auto-register (T93), AND
  // the config file actually exists on disk right now — a fresh `fs.existsSync`
  // check made AT SPAWN TIME (T123 §3.1 AC14 / BUG-32). `running` can be stale by
  // the time a session boots/resumes (the operator flipped the toggle in the
  // gap), so re-checking the file itself NARROWS the race: absent file ⇒ `[]` ⇒
  // `--mcp-config` omitted entirely, instead of pointing `claude` at a file that
  // isn't there ("MCP config file not found"). It does NOT eliminate the race —
  // the file can still vanish between THIS `existsSync` call and the spawned
  // `claude` process's own read of `--mcp-config`; see `shouldInjectMcpConfig`'s
  // docstring in `config-file.ts` for that residual TOCTOU window.
  setMcpArgsProvider(sharedMcpArgs)
  // ADR-0031: an ordinary spawn takes a credential of its own, so the server knows who opened what.
  setSessionMcpProvider({ args: sessionMcpArgs, release: releaseSessionMcp })
  // Credentials of an earlier run are dead weight, also when the server stays off this time.
  await clearScopedConfigs()
  // Missions v4 S-25: the argv of a session Harnu spawns for one step (its own credential, never ours).
  setScopedMcpArgsProvider(scopedMcpArgsFor)
  // ...and the observe tick's: its observer credential, for its folder.
  setObserverMcpConfigWriter(writeScopedMcpConfig)

  ipcMain.handle('mcp:status', async () => ({
    enabled: await readMcpEnabled(),
    port: listeningPort,
    connected: transports.size > 0,
    autoRegister: autoRegisterEnabled,
    // D3 (ADR-0004 / BUG-35): non-null only when this boot had to fall back
    // to a fresh port because the previously-stored one was taken.
    portFallbackWarning
  }))

  // T93: auto-register opt-out toggle (default ON). Refreshes the sync cache so the
  // NEXT spawn honors the new value immediately.
  ipcMain.handle('mcp:autoRegister:get', async () => {
    autoRegisterEnabled = await readMcpAutoRegister()
    return autoRegisterEnabled
  })
  ipcMain.handle('mcp:autoRegister:set', async (_e, enabled: boolean) => {
    await writeMcpAutoRegister(enabled === true)
    autoRegisterEnabled = enabled === true
    return autoRegisterEnabled
  })

  ipcMain.handle('mcp:setEnabled', async (_e, enabled: boolean) => {
    await writeMcpEnabled(enabled)
    try {
      if (enabled) await start()
      else await stop()
    } catch (err) {
      console.error('[mcp] toggle failed:', err)
    }
    return { enabled, port: listeningPort }
  })

  ipcMain.handle('mcp:getAudit', () => getAuditLog())

  // The friction opt-in ("Ask before agent actions"). Default OFF — agents act
  // without confirms. Turning it ON puts the per-action human confirm back in front
  // of EVERY mutating verb (and re-arms the containment check). Read live at every
  // gate assembly, so it takes effect on the next tool call, no restart.
  ipcMain.handle('mcp:ask:get', () => readMcpAsk())
  ipcMain.handle('mcp:ask:set', async (_e, ask: boolean) => {
    await writeMcpAsk(ask === true)
    return readMcpAsk()
  })

  // T474 B7: the typing kill-switch ("Allow agents to type into terminals"). Default ON. Read
  // live at every gate resolution, so it takes effect on the next call; turning it OFF also ends
  // every write lease (spec §6.5). A send already in flight completes.
  ipcMain.handle('mcp:agentTerminalWrites:get', () => readAgentTerminalWrites())
  ipcMain.handle('mcp:agentTerminalWrites:set', async (_e, enabled: boolean) => {
    await writeAgentTerminalWrites(enabled === true)
    if (enabled !== true) terminalLeases.revokeAll()
    return readAgentTerminalWrites()
  })

  // T564 U1: the browser kill-switch ("Allow agents to drive browser panes"). Default ON. Read live at every
  // plan, so it takes effect on the next call; every write verb refuses BROWSER_WRITES_DISABLED while it is
  // off, `list` and `close` keep working, and a verb already in flight completes (spec §7.4).
  ipcMain.handle('mcp:agentBrowserWrites:get', () => readAgentBrowserWrites())
  ipcMain.handle('mcp:agentBrowserWrites:set', async (_e, enabled: boolean) => {
    await writeAgentBrowserWrites(enabled === true)
    // Switching agent browser control off also ends every network capture an agent had running (spec §7.4).
    if (enabled !== true) stopAllBrowserCaptures()
    revokeAllBrowserLeases()
    return readAgentBrowserWrites()
  })

  // T44 S5: mission-grant management — list live grants + revoke.
  ipcMain.handle('mcp:grants:list', () => listGrants())
  ipcMain.handle('mcp:grants:revoke', (_e, { id }: { id: string }) => ({ ok: revokeGrant(id) }))

  // OFF by default — only start when the user has explicitly opted in.
  if (await readMcpEnabled()) {
    try {
      await start()
    } catch (err) {
      console.error('[mcp] start failed:', err)
    }
  }
}

/**
 * Tear the server down on disable / window unload / app quit: close every
 * per-session transport, the HTTP listener, and delete the config file. Safe to
 * call when never started. (The confirm gate's parked promises are denied by the
 * confirm shell's own `closeMcpConfirm`.)
 */
export async function closeMcpServer(): Promise<void> {
  await stop()
  closeGrants() // T44 S5: a grant never outlives the server (in-memory only)
  terminalLeases.revokeAll() // T474 B6: nor does a terminal write lease
  browserLeases.revokeAll() // T571: nor does a browser lease
  closeInheritOnce() // T72: an inherit-once allow never outlives the server either
  deps = null
}
