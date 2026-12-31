/**
 * A fake returned-id client for tests (T545 E1, ADR-0028 §2, the returned-id path).
 *
 * Harnu cannot mint this client's session id: a new session learns its id only when its first hook
 * posts it. The fake behaves the way the Antigravity CLI does (A6, E0), without any of its names:
 *
 * - `launch` refuses a native id, puts the row id in the spec's environment
 *   ({@link RETURNED_ROW_ENV}) and announces `session.started` naming only the row.
 * - `resume` knows the id at launch, so it binds at once (the minted path).
 * - A hook body is `{ harnuRow?: <row id>, event: { conversationId, ... } }`: the hook script wraps the
 *   CLI's stdin with the row id it read from its environment. `normalizeHook` surfaces both ids.
 * - The fold maps each event to a state and keeps no memory.
 *
 * It never spawns anything and reads no file.
 */
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  CapabilityManifest,
  LaunchRequest,
  ProcessSpec
} from '../../src/shared/agent-adapter'
import type { HookInput, HookSource, NormalizedHook } from '../../src/main/hook-source'

export const RETURNED_PROVIDER_ID = 'fake-returned'
/** The variable the fake's hook reads the row id from. */
export const RETURNED_ROW_ENV = 'FAKE_RETURNED_ROW'

export const RETURNED_MANIFEST: CapabilityManifest = {
  provider: RETURNED_PROVIDER_ID,
  cliVersion: '1.0.0',
  testedRange: { min: '1.0.0', max: '1.0.0' },
  withinTestedRange: true,
  mintsSessionId: false,
  resume: true,
  fork: false,
  transcriptTruth: false,
  usage: 'none',
  toolRestriction: 'none',
  toolRestrictionExact: false,
  toolCallGate: 'per-call',
  instructionInjection: 'none',
  mcpRegistration: 'none',
  headless: false,
  answersApprovals: true,
  externalSessions: 'none',
  receivesMessages: false,
  subagents: 'none',
  liveness: { firstEventMs: 30_000 },
  launch: { models: 'free-text', effort: false, postures: ['auto'] },
  extensions: []
}

const STATE_OF: Record<string, 'idle' | 'working' | 'needs-input'> = {
  SessionStart: 'working',
  PreInvocation: 'working',
  PreToolUse: 'working',
  PostToolUse: 'working',
  Stop: 'idle'
}

/** One hook body, the way the fake's hook script posts it. */
export function returnedHookBody(
  conversationId: string,
  harnuRow?: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { ...(harnuRow !== undefined ? { harnuRow } : {}), event: { conversationId, ...extra } }
}

export function normalizeReturnedHook(
  event: string,
  body: Record<string, unknown>
): NormalizedHook | null {
  const inner = body.event
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return null
  const e = inner as Record<string, unknown>
  const id = e.conversationId
  if (typeof id !== 'string' || id === '') return null
  const row = typeof body.harnuRow === 'string' && body.harnuRow !== '' ? body.harnuRow : undefined
  const out: Record<string, unknown> = { session_id: `${RETURNED_PROVIDER_ID}:${id}` }
  if (typeof e.toolName === 'string') out.tool_name = e.toolName
  if (typeof e.cwd === 'string') out.cwd = e.cwd
  return {
    sessionId: id,
    event,
    ...(event === 'PreToolUse' ? { gate: 'PreToolUse' as const } : {}),
    ...(row !== undefined ? { harnuSessionId: row } : {}),
    body: out
  }
}

export interface ReturnedIdAdapter extends AgentAdapter, HookSource {
  readonly calls: Array<{ command: string; req: LaunchRequest }>
}

export function createReturnedIdAdapter(): ReturnedIdAdapter {
  const calls: ReturnedIdAdapter['calls'] = []
  let ctx: AdapterContext | null = null

  const spec = (req: LaunchRequest, args: string[]): ProcessSpec => ({
    command: 'fake-returned',
    args,
    cwd: req.cwd,
    env: { [RETURNED_ROW_ENV]: req.harnuSessionId },
    secretEnv: []
  })

  return {
    id: RETURNED_PROVIDER_ID,
    displayName: 'Fake returned-id client',
    calls,
    async probe() {
      return structuredClone(RETURNED_MANIFEST)
    },
    async start(c) {
      ctx = c
    },
    async dispose() {
      ctx = null
    },
    async launch(req) {
      calls.push({ command: 'launch', req })
      if (req.nativeId !== undefined) throw new Error('A returned-id client takes no minted id')
      const args = req.prompt !== undefined ? [`--prompt-interactive=${req.prompt}`] : []
      ctx?.emit({
        ref: { harnuSessionId: req.harnuSessionId },
        at: Date.now(),
        type: 'session.started',
        provider: RETURNED_PROVIDER_ID,
        cwd: req.cwd
      })
      return { spec: spec(req, args) }
    },
    async resume(req) {
      calls.push({ command: 'resume', req })
      const ref = { harnuSessionId: req.harnuSessionId, nativeId: req.nativeId }
      const at = Date.now()
      ctx?.emit({ ref, at, type: 'session.started', provider: RETURNED_PROVIDER_ID, cwd: req.cwd })
      ctx?.emit({
        ref,
        at,
        type: 'identity.bound',
        harnuSessionId: req.harnuSessionId,
        nativeId: req.nativeId
      })
      return { spec: spec(req, [`--conversation=${req.nativeId}`]), nativeId: req.nativeId }
    },
    async release() {
      // Nothing to free: the fake holds no process.
    },

    foldHook(input: HookInput): AdapterEvent[] {
      const state = STATE_OF[input.event]
      if (!state) return []
      return [{ ref: { nativeId: input.sessionId }, at: input.ts, type: 'state.changed', state }]
    },
    forgetHook() {
      // The fold keeps no per-session state.
    },
    normalizeHook: normalizeReturnedHook,
    serializeDecision: (_gate, decision) =>
      decision ? JSON.stringify({ decision: decision.permissionDecision }) : '{}'
  }
}
