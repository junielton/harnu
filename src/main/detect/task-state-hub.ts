/**
 * The task-state hub (T389 P1W4 §7.4): the fold of per-session task state and its fan-out,
 * extracted from `hook-bridge.ts` so a second source can feed the same fold. Every consumer of
 * task state (the renderer's `claude:hook`, the four in-main observers, `getTaskStates`,
 * `hooks:stateFor`) keeps reading it from here, whichever source wrote it (ARB-5).
 *
 * `hook-bridge.ts` keeps `handleBridgeEvent` as a one-line delegate that stamps `source: 'hook'`
 * and re-exports the public surface, so no importer changes.
 *
 * T545 C4: the fold itself is the Claude adapter's (`providers/claude/hook-events.ts`), reached
 * through the router (`ingestHook`). The hub keeps what is Harnu's: the parked-session guard, the
 * companion arbitration, the terminal-edge rule, the latest state per session, and the fan-out of
 * what the adapter emitted (`state.changed`, `provider.error`). The golden corpus's
 * `hook-fanout.json` holds the fan-out to what it was before the move.
 */
import type { BrowserWindow } from 'electron'
import type { Admit } from '../companion/arbitration-core'
import { type FailureReason, type TaskState } from '../hook-state'
import { isHibernated } from '../hibernation'
import { noteSubagentActivity } from '../subagent-activity'
import type { ProviderErrorKind, ProviderId } from '../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER, parseSessionId } from '../../shared/session-id'
import {
  bindHookIdentity,
  forgetHook,
  ingestHook,
  readsHooks,
  resetAdapterRouterForTests,
  rowKeyOf,
  sessionAddress,
  type RoutedEvent
} from '../adapter-router'
import { noteSessionSign } from '../session-signal'

/**
 * Fields of the hook body that in-main observers may need (Your move). They never reach the
 * renderer's `claude:hook`: a prompt or a reply is session text, and the renderer has no use for it.
 */
export interface HookPayload {
  transcriptPath?: string
  cwd?: string
  prompt?: string
  lastAssistantMessage?: string
}

export interface BridgeEvent {
  sessionId: string
  event: string
  matcher?: string
  ts: number
  /** Only on StopFailure: the classified `error_type`. */
  failureReason?: FailureReason
  /** Only on StopFailure: the rate-limit reset, normalized to epoch-ms. */
  resetsAt?: number
  /** Claude Code's `agent_id`: set only for a hook fired by a subagent's own tool call. */
  agentId?: string
  /** Observer-only body fields; stripped from the renderer forward. */
  payload?: HookPayload
  /** Which writer produced the event. */
  source: 'hook' | 'companion'
  /**
   * T545 D1: set for a hook from another CLI's provider route. `sessionId` is then the session's
   * address (`copilot:<uuid>`), the key its state is stored under, and `nativeId` is what the
   * provider's adapter folds.
   */
  provider?: ProviderId
  nativeId?: string
  /**
   * T545 E1: Harnu's row id, when the provider's hook carried it (a client that returns its own id).
   * Only a post that passed the bridge's token check gets here.
   */
  harnuSessionId?: string
}

// Per-session task-state, folded in main so the renderer never imports the reducer from src/main —
// the store just applies the resolved state. The latest state per ROW KEY (`rowKeyOf`): the id the
// sidebar and the PTY index know the session by, so every reader that filters by a live PTY finds it
// (review of #528). A hook names its session by address; the liveness axis (T13): `pruneTaskState` drops a dead session's state and the MCP
// disclosure filters to live sessions only.
const states = new Map<string, TaskState>()
/** The address (`copilot:<uuid>`) behind a row key, for rows whose address is not the key itself. */
const addresses = new Map<string, string>()
/** T545 F5: why a session without hooks fails, from its `provider.error` until the state it explains. */
const failureKinds = new Map<string, ProviderErrorKind>()

/**
 * The hook bridge belongs to the provider a bare session id means (Claude Code), the only
 * hook-shaped adapter so far. A second one passes its own id when the bridge learns to tell them apart.
 */
const HOOK_PROVIDER = DEFAULT_SESSION_PROVIDER

/** The stored failure reasons do not change in Track C (ADR-0028 §3): kind back to reason. */
function failureReasonOf(kind: ProviderErrorKind): FailureReason {
  switch (kind) {
    case 'rate_limit':
    case 'overloaded':
      return kind
    case 'billing':
      return 'billing_error'
    default:
      return 'unknown'
  }
}

export type Disposition = 'applied' | 'record-only' | 'dropped'

export interface HubDeps {
  /** The T178 row #8 guard: a parked session's events are dropped before anything else. */
  isHibernated(sessionId: string): boolean
  /** What the arbiter says about this event. The default applies every hook event. */
  admit(ev: BridgeEvent): Admit
  /** The parity ledger's hook; the shell decides which events are worth a record. */
  record(ev: BridgeEvent, disposition: Disposition): void
}

const defaultDeps: HubDeps = {
  isHibernated,
  admit: (ev) => (ev.source === 'hook' ? 'apply' : 'record-only'),
  record: () => undefined
}
let deps: HubDeps = defaultDeps

/** Wired once by `companion/host.ts`; with no wiring the hub behaves exactly as it did in the bridge. */
export function configureHub(next: Partial<HubDeps>): void {
  deps = { ...deps, ...next }
}

/** Sessions whose terminal edge (a non-`clear` SessionEnd) was already admitted (ARB-2d). */
const ended = new Set<string>()

export function resetHubForTests(): void {
  deps = defaultDeps
  states.clear()
  addresses.clear()
  failureKinds.clear()
  resetAdapterRouterForTests()
  ended.clear()
  taskEventObservers.clear()
}

/**
 * Read-only view of the per-session hook FSM state. Exposed so the MCP server
 * (`mcp/server.ts`) can fold the same sidebar-dot truth into the redacted fleet
 * snapshot it discloses to agents. Returns the LIVE map (read-only typed) — the
 * caller iterates it into a plain record; it must never mutate it.
 */
export function getTaskStates(): ReadonlyMap<string, TaskState> {
  return states
}

/**
 * The folded state of one session, for `hooks:stateFor` (the synth→real migration resync). Takes the
 * row's key or the session's address.
 */
export function getTaskState(sessionId: string): TaskState | undefined {
  return states.get(rowKeyOf(sessionId))
}

/**
 * The states of the rows whose key is in `live`, under the row key and, for another client's row,
 * under its address too: `get_fleet` and the missions name such a row `copilot:<uuid>`.
 */
export function taskStatesOfLive(
  live: ReadonlySet<string>,
  from: ReadonlyMap<string, TaskState> = states
): Record<string, TaskState> {
  const out: Record<string, TaskState> = {}
  for (const [key, state] of from) {
    if (!live.has(key)) continue
    out[key] = state
    const address = addresses.get(key)
    if (address !== undefined) out[address] = state
  }
  return out
}

/** The address of a row key, for what is stored across restarts (the key itself for a Claude row). */
export function addressOfRow(key: string): string {
  return addresses.get(key) ?? key
}

/** A row was re-keyed (`pty:rekey`): its state follows it. */
export function moveTaskState(fromKey: string, toKey: string): void {
  if (fromKey === toKey) return
  for (const map of [states, addresses, failureKinds] as Array<Map<string, string>>) {
    const held = map.get(fromKey)
    if (held === undefined) continue
    map.delete(fromKey)
    // A hook that already reached the new key is newer than what the old one held.
    if (!map.has(toKey)) map.set(toKey, held)
  }
}

/**
 * Drop a session's folded hook state — called by `pty.ts` on every PTY teardown
 * (`onExit` / `pty:destroy` / `killAllPtys`) so a dead session stops being
 * disclosed as `working`/`needs-input` and the map can't grow unbounded (T13/BUG-1).
 */
export function pruneTaskState(sessionId: string): void {
  const address = addresses.get(sessionId) ?? sessionId
  states.delete(sessionId)
  failureKinds.delete(sessionId)
  addresses.delete(sessionId)
  ended.delete(address)
  const parsed = address === sessionId ? null : parseSessionId(address)
  if (parsed) forgetHook(parsed.provider, parsed.nativeId)
  else forgetHook(HOOK_PROVIDER, sessionId)
}

/**
 * A folded per-session task-state edge, forwarded to in-main observers (T79 S2). DISTINCT from
 * the renderer `claude:hook` wire: observers run inside the main process, so a feature (the
 * auto-digest engine) can react to a session going idle / ending WITHOUT round-tripping through
 * the renderer — and thus survive a renderer reload, like the hook bridge itself.
 */
export interface HookTaskEvent {
  /** The session's address (`copilot:<uuid>`; a bare id for Claude), what missions and queues store. */
  sessionId: string
  /** The folded state AFTER this event (`reduceTaskState`). */
  taskState: TaskState
  /** The raw hook event name (`Stop`, `SessionEnd`, `UserPromptSubmit`, …). */
  event: string
  /** Event timestamp (epoch ms). */
  ts: number
  /** Only when `taskState === 'failed'` (BUG-54 terminal ledger): the classified reason. */
  failureReason?: FailureReason
  /** Only when `taskState === 'failed'`: the rate-limit reset, epoch-ms. */
  resetsAt?: number
  /** Which writer produced the event (additive). */
  source?: 'hook' | 'companion'
  /** Observer-only body fields (transcript path, prompt, last reply); never sent to the renderer. */
  payload?: HookPayload
  /** Claude Code's `agent_id`: set when a subagent's own hook fired. */
  agentId?: string
}

/** In-main observers of the folded task-state edge (T79 S2 digest engine, …). */
type TaskEventObserver = (ev: HookTaskEvent) => void
const taskEventObservers = new Set<TaskEventObserver>()

/**
 * Subscribe to the folded per-session task-state edge in the MAIN process (T79 S2). Returns an
 * unsubscribe. An observer that throws is swallowed so it can never break the hook fold or the
 * renderer forward. Multiple observers are supported; each receives every event.
 */
export function addTaskEventObserver(cb: TaskEventObserver): () => void {
  taskEventObservers.add(cb)
  return () => {
    taskEventObservers.delete(cb)
  }
}

/** Never throws: an arbiter failure reads "legacy decides" (SEC-1). */
function admitSafely(ev: BridgeEvent): Admit {
  try {
    return deps.admit(ev)
  } catch {
    return ev.source === 'hook' ? 'apply' : 'drop'
  }
}

function recordSafely(ev: BridgeEvent, disposition: Disposition): void {
  try {
    deps.record(ev, disposition)
  } catch {
    // the ledger is evidence, never a dependency of the fold
  }
}

/**
 * A dropped legacy event for an owned session is still a sign of life: `claude:liveness` makes
 * the renderer bump its `lastEvent` anchor, so the stuck timer is not starved (ARB-2b).
 */
export function noteLiveness(
  sessionId: string,
  ts: number,
  getWindow: () => BrowserWindow | null
): void {
  const win = getWindow()
  if (win && !win.isDestroyed()) win.webContents.send('claude:liveness', { sessionId, ts })
}

const isTerminalEdge = (ev: BridgeEvent): boolean =>
  ev.event === 'SessionEnd' && ev.matcher !== 'clear'

/**
 * Fold an event into the per-session task-state FSM and fan it out to in-main observers + the
 * renderer — UNLESS the session is parked (T178 row #8, the one surface in the audit needing a
 * real new guard): a `Stop`/`SessionEnd` POSTed by a dying (or already-dead) process can land
 * AFTER the kill and, unguarded, both notify and re-animate a parked row's `taskState`. Guarded
 * in MAIN (not the renderer) — beside the existing `pruneTaskState` convention — so the MCP
 * disclosure (`getTaskStates`) and the in-main digest observers (`addTaskEventObserver`) see the
 * same truth as the renderer.
 *
 * Then the arbiter's say (ARB-2): an event the arbiter does not admit is recorded and never
 * applied. The terminal edge is the one exception (ARB-2d): a lost `bye` must not swallow the
 * edge the in-main observers depend on, so the first non-`clear` SessionEnd of a session is
 * admitted from either source and later ones are dropped. A companion event is never applied
 * outside `active`, the terminal edge included: it selects one event, it merges no value.
 */
export function ingest(ev: BridgeEvent, getWindow: () => BrowserWindow | null): void {
  if (deps.isHibernated(rowKeyOf(ev.sessionId))) return
  // T545 E1: the hook names Harnu's row and its own id: bind them before anything else, so no verdict
  // below can leave a launched session unbound. Binds only a row still awaiting its identity.
  const replayed: RoutedEvent[] =
    ev.provider !== undefined && ev.harnuSessionId !== undefined && ev.nativeId !== undefined
      ? bindHookIdentity(ev.provider, ev.harnuSessionId, ev.nativeId)
      : []
  // After the binding above: the row this session is, wherever the sidebar and the PTY look it up.
  const rowKey = rowKeyOf(ev.sessionId)
  // T545 C5: any hook is a sign the event channel works, whatever the arbiter decides below.
  noteSessionSign(ev.nativeId ?? ev.sessionId)
  // T547: a subagent's own tool call is a sign of life for its PARENT even though
  // the fold below keeps the parent's state honest about its main thread.
  if (ev.agentId !== undefined && ev.source === 'hook') noteSubagentActivity(rowKey, ev.ts)
  let verdict = admitSafely(ev)
  if (isTerminalEdge(ev)) {
    const eligible = ev.source === 'hook' || verdict === 'apply'
    if (!eligible) {
      recordSafely(ev, verdict === 'drop' ? 'dropped' : 'record-only')
      return
    }
    if (ended.has(ev.sessionId)) {
      recordSafely(ev, 'dropped')
      if (ev.source === 'hook') noteLiveness(rowKey, ev.ts, getWindow)
      return
    }
    ended.add(ev.sessionId)
    verdict = 'apply'
  }
  if (verdict !== 'apply') {
    recordSafely(ev, verdict === 'drop' ? 'dropped' : 'record-only')
    if (ev.source === 'hook') noteLiveness(rowKey, ev.ts, getWindow)
    return
  }
  recordSafely(ev, 'applied')
  // The fold is the adapter's: one hook in, the events it means out (T545 C4).
  let next: TaskState | undefined
  let errorKind: ProviderErrorKind | undefined
  // The hooks that outran the binding were folded but held; their last state stands unless this
  // hook moves one.
  for (const { event } of replayed) {
    if (event.type === 'state.changed' && event.state !== 'unknown') next = event.state
  }
  for (const { event } of ingestHook(ev.provider ?? HOOK_PROVIDER, {
    sessionId: ev.nativeId ?? ev.sessionId,
    event: ev.event,
    ts: ev.ts,
    ...(ev.matcher !== undefined ? { matcher: ev.matcher } : {}),
    ...(ev.agentId !== undefined ? { agentId: ev.agentId } : {}),
    ...(ev.failureReason !== undefined ? { failureReason: ev.failureReason } : {})
  })) {
    if (event.type === 'state.changed' && event.state !== 'unknown') next = event.state
    else if (event.type === 'provider.error') errorKind = event.kind
  }
  if (next === undefined) return
  states.set(rowKey, next)
  if (rowKey !== ev.sessionId) addresses.set(rowKey, ev.sessionId)
  // `resetsAt` stays the bridge's: ADR-0028 §3's `provider.error` carries no reset time.
  const failure =
    next === 'failed'
      ? {
          failureReason: errorKind !== undefined ? failureReasonOf(errorKind) : 'unknown',
          resetsAt: ev.resetsAt
        }
      : {}
  const edge = { sessionId: ev.sessionId, taskState: next, event: ev.event, ts: ev.ts, ...failure }
  fanOut(
    {
      ...edge,
      source: ev.source,
      ...(ev.payload !== undefined ? { payload: ev.payload } : {}),
      ...(ev.agentId !== undefined ? { agentId: ev.agentId } : {})
    },
    { ...edge, sessionId: rowKey, source: ev.source },
    getWindow
  )
}

/**
 * T79 S2: the folded edge goes to the in-main observers (the auto-digest engine) BEFORE the renderer.
 * An observer throw never breaks the fold. `wire` is what the renderer may see of it: an observer names
 * the session by its address, the renderer by its row key.
 */
function fanOut(
  edge: HookTaskEvent,
  wire: Omit<HookTaskEvent, 'payload' | 'agentId'>,
  getWindow: () => BrowserWindow | null
): void {
  for (const obs of taskEventObservers) {
    try {
      obs(edge)
    } catch (err) {
      console.error('[hook-bridge] task-event observer threw', err)
    }
  }
  const win = getWindow()
  if (win && !win.isDestroyed()) win.webContents.send('claude:hook', wire)
}

/**
 * T545 F5: what the router delivered for a client that has no hooks (its adapter reads a server). A
 * client with hooks is skipped: {@link ingest} already stored and forwarded the same events.
 *
 * The state is kept under the key the session's row has now (`keyOf`, which follows a re-key), because
 * that is what the renderer, the fleet snapshot and the PTY's prune ask by. The edge is named
 * `state.changed`, never after a hook of Claude's: the observers that act on a hook's name read
 * Claude's own transcript.
 */
export function observeRouted(
  { provider, address, event }: RoutedEvent,
  getWindow: () => BrowserWindow | null,
  keyOf: (harnuSessionId: string) => string
): void {
  if (
    event.type !== 'state.changed' &&
    event.type !== 'provider.error' &&
    event.type !== 'session.ended'
  )
    return
  if (readsHooks(provider)) return
  const row = event.ref.harnuSessionId
  const key = row !== undefined ? keyOf(row) : rowKeyOf(address)
  if (!key || deps.isHibernated(key)) return
  if (event.type === 'provider.error') {
    failureKinds.set(key, event.kind)
    return
  }
  const kind = failureKinds.get(key)
  failureKinds.delete(key)
  if (event.type === 'session.ended' || event.state === 'unknown') {
    // `unknown` reaches the row as the adapter layer's own signal (`session-signal.ts`).
    states.delete(key)
    addresses.delete(key)
    return
  }
  states.set(key, event.state)
  // Named to the observers as `ingest` names a hook's session: by its address, once it has one.
  const named =
    event.ref.nativeId !== undefined
      ? sessionAddress(provider, event.ref.nativeId)
      : (addresses.get(key) ?? key)
  if (named !== key) addresses.set(key, named)
  const edge = {
    sessionId: named,
    taskState: event.state,
    event: event.type,
    ts: event.at,
    ...(event.state === 'failed'
      ? { failureReason: kind !== undefined ? failureReasonOf(kind) : 'unknown' }
      : {})
  } satisfies HookTaskEvent
  fanOut(edge, { ...edge, sessionId: key }, getWindow)
}
