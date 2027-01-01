/**
 * Pure core for `create_session`'s honest ACK (ADR-0003 / this card).
 *
 * `ok: true` must mean the session MATERIALIZED — a real process AND a
 * transcript under `~/.claude/projects/<slug>/` — not merely that the
 * renderer accepted the dispatch (a `syntheticId`, a receipt for intent).
 * `createSessionHandler` (`tool-handlers.ts`) is the thin shell: it resolves
 * the boot config (electron/fs-bound) and hands primitives to
 * {@link runCreateSession} here, which owns the actual decision — reserve →
 * dispatch → await materialization → release — deterministically, with every
 * side-effecting collaborator injected (ADR-0001). BUG-58: a materialization
 * TIMEOUT is the one exit path that does NOT release — the reservation is
 * held until the spawn resolves (see the timeout branch below).
 */

import type { ProviderId } from '../../shared/agent-adapter'
import type { CapabilityGates } from '../../shared/capability-gates'
import {
  DEFAULT_SESSION_PROVIDER,
  isBareSessionUuid,
  qualifiedSessionId
} from '../../shared/session-id'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { asRecord, dispatchSucceeded, steerError, textResult } from './tool-result'

/** The renderer's report that a synthetic id migrated to a real, on-disk session. */
export interface Materialization {
  syntheticId: string
  sessionId: string
  folder: string
}

/** Side-effecting collaborators {@link runCreateSession} needs, injected by the shell. */
export interface CreateSessionDeps {
  /** Dispatch `session.create` (already includes the folder-adopt retry). */
  dispatchCreate: (payload: Record<string, unknown>) => Promise<unknown>
  /** Wait up to `timeoutMs` for `syntheticId` to materialize; `null` on timeout. */
  awaitMaterialization: (syntheticId: string, timeoutMs: number) => Promise<Materialization | null>
  /** Why the spawn of `syntheticId` failed, when it is known to have. */
  materializationFailure?: (syntheticId: string) => string | undefined
  /** Runs for a spawn known to have failed, before its error is answered. */
  onSpawnFailed?: (syntheticId: string) => void
  /** Claim single occupancy for `folder`; `false` if already occupied. */
  tryReserve: (folder: string) => boolean
  /** Record the syntheticId the reserved folder's dispatch resolved to (AC5 lookup). */
  attachSyntheticId: (folder: string, syntheticId: string) => void
  /** Release the occupancy claimed by `tryReserve` — always called, success or not. */
  release: (folder: string) => void
  /**
   * BUG-33 AC5: polled right before `dispatchCreate` — the ONE commit point
   * `create_session` has. `true` means the 120s tool deadline already fired
   * (the caller's `TOOL_TIMEOUT` already went out): abort instead of
   * dispatching a session nobody will read the ACK for. Omitted ⇒ never
   * fired (existing callers/tests are unaffected).
   */
  deadlineFired?: () => boolean
  /**
   * Missions v4 S-26: runs once, after the session materialized and before the ACK, for a session
   * started for one step of a mission. It binds the step (its card, the attached worker) and returns
   * the fields the ACK gains. It never throws into the ACK: a failure is the returned `bindError`, the
   * session being alive either way. Omitted for a plain session.
   */
  bindMaterialized?: (mat: Materialization) => Promise<Record<string, unknown> | undefined>
  /**
   * BUG-296: the session did not materialize in time but was not torn down. A session started for a
   * step is still owed its attach, or the news that it never got one. Fire and forget.
   */
  onNotMaterialized?: (syntheticId: string) => void
  /**
   * Missions v4 S-34: runs once, after the session materialized, and returns the fields the ACK gains
   * (the proactive `missionHint`). A hint never fails the ACK: a throw is dropped. Omitted for a session
   * started for a step, and for a caller that is exempt.
   */
  hint?: () => Promise<Record<string, unknown> | undefined>
}

/** Echoed alongside the ACK; carried through unchanged from the resolved boot config. */
export interface CreateSessionAckExtras {
  effectiveModel?: string | null
  effectiveEffort?: string | null
  /** T545 D3: the client the session runs on, absent for the default client. */
  provider?: ProviderId
}

/**
 * T545 D3: the longest first prompt another client takes. It starts with the prompt on its command
 * line and has no paste after boot, so a longer one is refused up front instead of failing the spawn.
 * The same budget as a Claude boot prompt in argv.
 */
export const CLIENT_PROMPT_MAX_CHARS = 24_000

/** What {@link checkClient} reads about the clients Harnu has (T545 D3). */
export interface ClientCheckDeps {
  hasAdapter: (provider: ProviderId) => boolean
  isEnabled: (provider: ProviderId) => boolean
  /** BUG-43: why the client does not run on this system, or null. Absent: every client does. */
  unsupportedHere?: (provider: ProviderId) => string | null
  displayName: (provider: ProviderId) => string
  gates: (provider: ProviderId) => CapabilityGates
  /** Every provider Harnu has an adapter for, on or off. */
  known: () => ProviderId[]
  /**
   * T545 E1: whether Harnu mints the client's session id. A client that returns its own names it
   * only when its first prompt runs. Absent: every client mints.
   */
  mintsSessionId?: (provider: ProviderId) => boolean
  /** T545 F7: whether the client takes Harnu's MCP server at launch, so a step's session gets its verbs. */
  registersMcp: (provider: ProviderId) => boolean
}

/** {@link checkClient}'s answer: the client to stamp (none for the default), or the refusal. */
export type ClientCheck =
  { ok: true; provider?: ProviderId } | { ok: false; code: string; result: CallToolResult }

function clientRefusal(error: string, message: string, next: string, why: string): ClientCheck {
  const denial = { error, message, nextActions: [{ do: next, why }] }
  return {
    ok: false,
    code: error,
    result: { content: [{ type: 'text', text: JSON.stringify(denial) }], isError: true }
  }
}

/**
 * T545 D3: whether a session may start on `provider`, decided before anything is reserved or
 * dispatched. One rule for `create_session` and a card dispatch. No provider, or the default one, is
 * today's call and is never checked: it is always there.
 */
export function checkClient(
  provider: ProviderId | undefined,
  req: {
    missionId?: string
    bootOverride?: { model?: string; effort?: string }
    prePrompt?: string
    /**
     * T545 E1 (plan D-3): false when the caller starts the session without a first prompt. Absent for
     * a caller that always sends one (a card dispatch carries its boot prompt).
     */
    hasFirstPrompt?: boolean
  },
  deps: ClientCheckDeps
): ClientCheck {
  if (provider === undefined || provider === DEFAULT_SESSION_PROVIDER) return { ok: true }
  if (!deps.hasAdapter(provider)) {
    return clientRefusal(
      'UNKNOWN_PROVIDER',
      `Harnu has no client named "${provider}". Known: ${deps.known().join(', ')}`,
      'Pass one of the known clients, or leave provider out for the default one.',
      'A session can only start on a client Harnu has an adapter for.'
    )
  }
  const name = deps.displayName(provider)
  // Asked before the switch: turning the client on would not help.
  const unsupported = deps.unsupportedHere?.(provider) ?? null
  if (unsupported !== null) {
    return clientRefusal(
      'CLIENT_UNSUPPORTED_HERE',
      unsupported,
      'Leave provider out to start on the default client. Do not retry.',
      'No setting turns this client on here: Harnu cannot run it on this system yet.'
    )
  }
  if (!deps.isEnabled(provider)) {
    return clientRefusal(
      'CLIENT_DISABLED',
      `${name} is an experimental client and is off. The operator turns it on in Settings → Clients and restarts Harnu`,
      'Ask the operator to turn the client on, or leave provider out.',
      'An experimental client starts nothing until the operator turns it on.'
    )
  }
  const gates = deps.gates(provider)
  // T545 F7: a step's session reports through its step's verbs, so its client must take the server.
  if (req.missionId !== undefined && !deps.registersMcp(provider)) {
    return clientRefusal(
      'CLIENT_NO_MCP',
      `${name} takes no Harnu verbs, so it cannot work a mission step`,
      'Start the step on the default client, or start this session without missionId and stepId.',
      'A session started for a step reports through the mission verbs, which this client does not take.'
    )
  }
  if (req.bootOverride?.effort !== undefined && !gates.effortField.on) {
    return clientRefusal(
      'INVALID_BOOT_OVERRIDE',
      `${name} takes no effort: pass bootOverride without effort`,
      'Pass bootOverride with model only, or leave it out.',
      'This client has no effort setting, so the value would be dropped without a word.'
    )
  }
  if (req.prePrompt !== undefined && req.prePrompt.trim().length > CLIENT_PROMPT_MAX_CHARS) {
    return clientRefusal(
      'PROMPT_TOO_LARGE',
      `${name} takes a first prompt of at most ${CLIENT_PROMPT_MAX_CHARS} characters (this one is ${req.prePrompt.trim().length})`,
      'Send a shorter prePrompt, or put the details in a file and point the prompt at it.',
      'This client starts with its first prompt on its command line and has no paste after boot.'
    )
  }
  // T545 E1 (plan D-3): such a client names its session only from the hook its first prompt fires,
  // so a session started without one would never bind, and `ok: true` would never come.
  // Codex names it as it starts, but lists it only once a prompt ran, and that is what the ACK waits for.
  if (req.hasFirstPrompt === false && deps.mintsSessionId?.(provider) === false) {
    return clientRefusal(
      'FIRST_PROMPT_REQUIRED',
      `${name} names its session only when its first prompt runs, so a session started without one would never be bound`,
      'Send a prePrompt with the first thing the session should do.',
      'Harnu learns the session id from the hook its first prompt fires.'
    )
  }
  return { ok: true, provider }
}

/**
 * Bounded wait for a spawn to materialize (ADR-0003 §4). Tuned for caller
 * ergonomics, not worst-case coverage — the field observed a ~14-minute tail;
 * a deadline that generous makes the verb unusable. Safe only because a late
 * materialization is never attached to a folder that has since moved on
 * (AC4) — see the single-occupancy release below.
 */
export const MATERIALIZE_DEADLINE_MS = 60_000

/**
 * The full `create_session` decision (spec §3.2): refuse a folder with a spawn
 * already in flight (AC3 — the structural fix for the 2026-07-18 five-process
 * collision), else dispatch, then await materialization before ever claiming
 * `ok:true` (AC1/AC2). The folder's occupancy is released on every exit path
 * EXCEPT a materialization timeout (BUG-58) — see the timeout branch below —
 * so a legitimate retry after a real failure is never itself refused as a
 * phantom duplicate, while a spawn that is merely slow can't be raced by a
 * blind retry either.
 */
export async function runCreateSession(
  folder: string,
  payload: Record<string, unknown>,
  ack: CreateSessionAckExtras,
  deps: CreateSessionDeps,
  deadlineMs: number = MATERIALIZE_DEADLINE_MS
): Promise<CallToolResult> {
  if (!deps.tryReserve(folder)) {
    return steerError('SESSION_ALREADY_IN_FLIGHT', folder)
  }
  // BUG-58: set right before the timeout return below — every OTHER exit path
  // (including an unexpected throw from dispatchCreate/awaitMaterialization)
  // still releases via `finally`, exactly as before.
  let heldOnTimeout = false
  try {
    if (deps.deadlineFired?.()) {
      return steerError('DEADLINE_FIRED', folder)
    }
    const result = await deps.dispatchCreate(payload)
    if (!dispatchSucceeded(result)) {
      return textResult({ ok: false, op: 'create_session', result, ...ack })
    }
    const syntheticId = asRecord(result).syntheticId
    if (typeof syntheticId !== 'string' || syntheticId.length === 0) {
      // Defensive: a dispatch that "succeeded" but carries no syntheticId can't be
      // awaited for materialization. Never seen in practice (command-router always
      // mints one on success) — pass the raw result through rather than hang.
      return textResult({ ok: true, op: 'create_session', result, ...ack })
    }
    deps.attachSyntheticId(folder, syntheticId)
    const mat = await deps.awaitMaterialization(syntheticId, deadlineMs)
    if (!mat) {
      // S-3b: a spawn known to have failed is not a slow boot. The folder is released below.
      const failure = deps.materializationFailure?.(syntheticId)
      if (failure !== undefined) {
        deps.onSpawnFailed?.(syntheticId)
        return steerError(failure, folder, syntheticId)
      }
      // BUG-58: the dispatched session is NOT torn down — the field has
      // observed a ~14-minute materialization tail, and killing a spawn that
      // is merely slow throws away healthy work. Hold the folder's reservation
      // (do not release below) so a blind retry can't land a second process in
      // the same working tree; ownership of the release transfers to whichever
      // resolves the in-flight registration first — real materialization or
      // the TTL reap — both wired through `evictObservedSessions` in
      // tool-handlers.ts. Carry the syntheticId so the caller can adopt/poll it.
      heldOnTimeout = true
      deps.onNotMaterialized?.(syntheticId)
      return steerError('SPAWN_NOT_MATERIALIZED', folder, syntheticId, ack.provider)
    }
    let bound: Record<string, unknown> | undefined
    if (deps.bindMaterialized) {
      try {
        bound = await deps.bindMaterialized(mat)
      } catch (err) {
        bound = { bindError: err instanceof Error ? err.message : String(err) }
      }
    }
    let hint: Record<string, unknown> | undefined
    if (deps.hint) {
      try {
        hint = await deps.hint()
      } catch {
        hint = undefined
      }
    }
    // T545 D3: another client's native id is qualified with its client, never read as Claude's.
    const qualifiedId = isBareSessionUuid(mat.sessionId)
      ? ack.provider
        ? `${ack.provider}:${mat.sessionId}`
        : qualifiedSessionId(mat.sessionId)
      : null
    return textResult({
      ok: true,
      op: 'create_session',
      result: {
        ...asRecord(result),
        sessionId: mat.sessionId,
        // T545 C3: the same id as `provider:nativeId`, once it is a real session id.
        ...(qualifiedId ? { qualifiedId } : {})
      },
      ...ack,
      ...(bound ?? {}),
      ...(hint ?? {})
    })
  } finally {
    if (!heldOnTimeout) deps.release(folder)
  }
}
