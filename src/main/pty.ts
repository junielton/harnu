import { DEFAULT_SESSION_PROVIDER, isBareSessionUuid } from '../shared/session-id'
import { randomUUID } from 'crypto'
import type {
  GuideKind,
  GuideTopic,
  LaunchRequest,
  Posture,
  ProviderId
} from '../shared/agent-adapter'
import { assertClientRunsHere, manifestReceivesMessages, resolveAgentLaunch } from './agent-launch'
import { takeAgentStart } from './agent-start'
import { app, ipcMain, BrowserWindow } from 'electron'
import os from 'os'
import { existsSync, readdirSync, rmSync } from 'fs'
import { mkdir, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { Worker } from 'node:worker_threads'
import { createSessionScreens, type ScreenWorker, type SessionScreen } from './session-screens'
import { resolveClaudePath } from './claude-cli'
import {
  applyCompanionArgv,
  applyCompanionEnv,
  companionHelloSeen,
  isSideloadBlocked,
  markSideloadBlocked,
  releaseCompanionSpawn,
  reportCompanionSideloadExit,
  trustFor,
  type CompanionSpawnPlan,
  type CompanionSpawnProvider
} from './companion/spawn-inject'
import {
  injectedPluginDirs,
  shouldRetryWithoutSideload,
  stripInjectedPluginDirs,
  RETRY_WINDOW_MS
} from './companion/sideload-retry-core'
import { defaultShell } from './shell-resolve'
import { resolveClaudeBootArgs, getResolvedConfig } from './claude-config'
import {
  buildClaudeArgs,
  forceReadOnlyPermission,
  mergeBootConfig,
  spillOversizedPromptArgs,
  withOptionArgs,
  type ClaudeBootConfig
} from './claude-args'
import {
  sanitizeCorrective,
  withReviewCorrective,
  type ReviewCorrective
} from './review-corrective'
import { injectHookSettings, type HookSettingsBlobOptions } from './hook-settings-blob'
import { forceDowngradePermission } from './mcp/agent-boot'
import { orderMcpArgs } from './mcp/config-file'
import {
  scopedSpawnLine,
  verbsOf,
  takePendingSpawn,
  type ClientScope,
  type PendingSpawn,
  type Scope,
  type StepScope
} from './mcp/scope'
import { rememberScopedSession, scopedSessionFor } from './mcp/scoped-sessions'
import {
  isWithheldSession,
  noteRunSpawnedSession,
  takeRunSpawn,
  tickSessionsReady
} from './automations/tick-sessions'
import { linkRunSession } from './automations/run-ledger'
import {
  noteSessionRekey,
  noteSpawnedSessionId,
  noteStepWithoutVerbs,
  type NoVerbsWhy
} from './mcp/session-boot'
import type { SpawnOwner } from './companion/session-table'
import { PtySessionIndex } from './pty-session-index'
import {
  companionHost,
  setCompanionSessionKeyResolver,
  setCompanionSessionOwnedResolver,
  setCompanionSpawnKindResolver
} from './companion/host'
import { pruneTaskState } from './hook-bridge'
import { getTaskState, moveTaskState } from './detect/task-state-hub'
import { rekeyAdapterTelemetry } from './telemetry-store'
import type { TaskState } from './hook-state'
import { RingBuffer } from './pty-ring-buffer'
import {
  flush,
  hostGeneration,
  inject,
  killAll,
  cleanupPtys,
  onNote,
  onOutput,
  PtyHostGoneError,
  release,
  spawn,
  type IPty,
  type PtyExit,
  isPtyHostDown,
  PtyHostDownError,
  setTerminalLooks,
  hostLink,
  type HoldSource
} from './pty-host/client'
import type { TerminalLooks } from './pty-host/protocol'
import {
  applyResizeNote,
  applyWriteNote,
  probeCopied,
  probeRelayed,
  probeWrote,
  relaysPtyData
} from './pty-link'
import { PTY_HOST_DOWN } from './pty-host/protocol'
import { foregroundProcessName } from './detect/foreground-process'
import { sanitizeSpawnEnv, mergeLoginPath, loginPathOnce } from './appimage-env'
import { arm, isArmed, shouldArmAtSpawn, tellUnguarded } from './orchestrator-guard'
import { ensureShelvedRestored, type ShelvedRestoreFailure } from './gc/shelve-restore-shell'
import { HARNU_ORCHESTRATOR_DOC } from './harnu-orchestrator'
import { resolveModeContract } from './extensions/extensions-loader'
import {
  getUserProjectAutoOrganize,
  getUserProjectOrchestratorDefault,
  normalizePath as normalizeFolderPath
} from './user-projects'
import { autoOrganizeLine } from './auto-organize-line'
import {
  clearHibernated,
  isHibernated,
  markHibernated,
  markParking,
  isParking,
  clearParking,
  recordPark,
  recordWake,
  missionOwnersWithLiveChildren,
  type WakeGesture
} from './hibernation'
import { harnuOwnsSession, type SpawnOrigin } from './messaging-socket'
import {
  evaluateFleet,
  OnScreenSessions,
  type LiveSession,
  type Trigger,
  type FleetKind,
  type FleetTaskState
} from './fleet-policy'
import { getTaskStates } from './hook-bridge'
import { markSessionLive } from './claude-reader'
import { operatorTyping } from '../shared/operator-input'
import { getPolicy } from './monitor/policy-store'
import {
  AGENT_TERMINAL_SIZE,
  isTerminalReply,
  TOMBSTONE_MS,
  tailSnapshot,
  terminalRegistry,
  type TerminalOrigin
} from './terminal-registry'
import { isPointerMotion } from './message-notice-guard'
import { terminalLeases } from './terminal-lease'
import {
  ScreenModel,
  dropScreenModel,
  pruneScreenModels,
  scheduleScreenModelDrop,
  screenModelFor,
  setScreenModel
} from './terminal-screen'
import type { SpawnKind } from '../shared/spawn-kind'
import { adapterFor } from './adapter-registry'
import {
  adapterBindings,
  addRouterSink,
  cancelAdapterLaunch,
  noteKnownSession,
  releaseAdapterBinding,
  releaseAdapterSession,
  routeAdapterEvent,
  sessionAddress
} from './adapter-router'
import {
  cancelApprovalEvents,
  noteStraySession,
  reviewApprovals,
  setSessionHolds
} from './provider-approvals'
import { forgetSessionSignal, moveSessionSignal, noteAgentInput } from './session-signal'
import { setRunningProcessSource, type RunningProcess } from './running-processes'

/**
 * Resolve a requested cwd to a directory that actually exists on disk.
 *
 * node-pty calls `chdir(2)` in the child before exec; a non-existent path
 * fails with `chdir(2) failed.: No such file or directory` and the PTY exits
 * before producing any output. We see this when a session's `projectPath`
 * (from `sessions-index.json#originalPath`) points at a worktree that has
 * since been pruned (PR merged → branch deleted → `git worktree prune` ran).
 *
 * Strategy: walk up the requested path until we find an existing ancestor;
 * fall back to `~` if nothing in the chain exists. The walk is bounded by
 * `dirname` reaching its fixed point (`/` → `/`, `C:\` → `C:\`).
 *
 * Logs a warning when the requested path was substituted so callers (renderer
 * toast, log scraper) can surface it.
 */
function resolveCwd(requested: string | undefined): string {
  const home = os.homedir()
  if (!requested) return home
  if (existsSync(requested)) return requested

  let p = requested
  let prev = ''
  while (p && p !== prev) {
    if (existsSync(p)) {
      console.warn(`[pty] cwd "${requested}" missing; falling back to nearest ancestor "${p}"`)
      return p
    }
    prev = p
    p = dirname(p)
  }
  console.warn(`[pty] cwd "${requested}" has no existing ancestor; falling back to home "${home}"`)
  return home
}

/**
 * Build the POSIX `/bin/sh` command that prints the stale-directory notice with
 * ANSI styling, given the (untrusted) original cwd.
 *
 * SECURITY: the cwd is **never** interpolated into the `-c` script. It is passed
 * as a positional parameter (`$1`) and referenced through printf `%s`
 * conversions, so a malicious cwd — `$(touch /tmp/PWNED)`, backticks, embedded
 * single quotes, `;rm -rf` — is treated as an inert literal string and can never
 * reach an interpreted position. (`%s` performs no escape/word processing, and
 * the ANSI escapes / newlines live entirely in the static format operand.)
 *
 * Exported for unit testing of the injection guard.
 */
export function buildPosixMissingDirNotice(cwd: string): { command: string; args: string[] } {
  // Static printf format operand. `\033` = ESC, `\047` = single quote (so the
  // displayed `mkdir -p '...'` carries no *literal* single quotes that could
  // break the single-quoting of the format in the `-c` body), `%s` = cwd slot.
  const format = [
    '\\033[33mThis session\\047s original directory no longer exists:\\033[0m',
    '  \\033[2m%s\\033[0m',
    '',
    'The session log is preserved at \\033[2m~/.claude/projects/\\033[0m,',
    'but `claude --resume` cannot pick it up without the original cwd.',
    '',
    'Recreate the directory (\\033[36mmkdir -p \\047%s\\047\\033[0m)',
    'or pick a different session from the sidebar.',
    ''
  ].join('\\n')
  // `$0` = "sh", `$1` = cwd. The cwd reaches printf only as the `"$1"` argument,
  // which `%s` renders verbatim — no shell or printf interpretation.
  return { command: '/bin/sh', args: ['-c', `printf '${format}' "$1" "$1"`, 'sh', cwd] }
}

/**
 * Build the (command, args) that print the "original directory is gone" notice
 * and exit, per platform. POSIX uses `/bin/sh -c printf` with ANSI styling
 * (see `buildPosixMissingDirNotice`); Windows uses PowerShell (no `/bin/sh`),
 * plain text.
 */
function buildMissingDirNotice(cwd: string): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    const lines = [
      "This session's original directory no longer exists:",
      `  ${cwd}`,
      '',
      'The session log is preserved at ~/.claude/projects/,',
      'but `claude --resume` cannot pick it up without the original cwd.',
      '',
      'Recreate the directory or pick a different session from the sidebar.',
      ''
    ]
    const body = lines.map((l) => `Write-Host '${l.replace(/'/g, "''")}'`).join('; ')
    // Always PowerShell here: the `-NoProfile -Command` flags below are
    // PowerShell-only, so we must not fall back to `%ComSpec%` (typically
    // cmd.exe, which would mis-parse them). `defaultShell()` is for the
    // interactive split-terminal shell, not this fixed notice command.
    return { command: 'powershell.exe', args: ['-NoProfile', '-Command', body] }
  }
  return buildPosixMissingDirNotice(cwd)
}

/**
 * A session or terminal was about to start in a shelved worktree and the restore failed (U2.3a,
 * design C3). Thrown for a plain terminal, which must never fall back to an ancestor or home: that
 * is the BUG-144 shape. A Claude session shows {@link buildRestoreFailedNotice} instead.
 */
export class ShelvedRestoreError extends Error {
  constructor(
    readonly reason: ShelvedRestoreFailure,
    message: string,
    readonly folder: string
  ) {
    super(`Could not restore the shelved worktree ${folder}: ${message}`)
    this.name = 'ShelvedRestoreError'
  }
}

/**
 * The POSIX notice for a shelved worktree that could not be restored. Same injection guard as
 * {@link buildPosixMissingDirNotice}: the (untrusted) cwd and the failure message reach printf
 * only as the positional arguments `$1` and `$2`, never inside the `-c` script.
 *
 * Exported for unit testing of the injection guard.
 */
export function buildPosixRestoreFailedNotice(
  cwd: string,
  message: string
): { command: string; args: string[] } {
  const format = [
    '\\033[33mThis session\\047s worktree was shelved and could not be restored:\\033[0m',
    '  \\033[2m%s\\033[0m',
    '',
    '%s',
    '',
    'Nothing was lost: the work is archived. Open Cleanup (Shelved), press Restore and try again,',
    'or run `git worktree add` on the same path by hand. The session log is preserved at',
    '\\033[2m~/.claude/projects/\\033[0m.',
    ''
  ].join('\\n')
  return { command: '/bin/sh', args: ['-c', `printf '${format}' "$1" "$2"`, 'sh', cwd, message] }
}

/**
 * The PowerShell notice for a shelved worktree that could not be restored. PowerShell ends a
 * single-quoted string at U+2018, U+2019, U+201A and U+201B as well as at an ASCII apostrophe, and
 * the cwd and the failure message are untrusted, so all four are doubled.
 *
 * Exported for unit testing of the quoting.
 */
export function buildPowerShellRestoreFailedNotice(
  cwd: string,
  message: string
): { command: string; args: string[] } {
  const lines = [
    "This session's worktree was shelved and could not be restored:",
    `  ${cwd}`,
    '',
    message,
    '',
    'Nothing was lost: the work is archived. Open Cleanup (Shelved), press Restore and try again,',
    'or run `git worktree add` on the same path by hand.',
    ''
  ]
  const body = lines
    .map((l) => `Write-Host '${l.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`)
    .join('; ')
  return { command: 'powershell.exe', args: ['-NoProfile', '-Command', body] }
}

function buildRestoreFailedNotice(
  cwd: string,
  message: string
): { command: string; args: string[] } {
  if (process.platform === 'win32') return buildPowerShellRestoreFailedNotice(cwd, message)
  return buildPosixRestoreFailedNotice(cwd, message)
}

// `claudeSessionId` must be a bare session uuid (`isBareSessionUuid`, the JSONL
// filename `claude --resume` looks up) before it is appended to the `claude`
// argv (defense-in-depth): the value originates from disk/renderer state, and
// even though it goes through `spawn`'s argv (not a shell), pinning the shape
// rejects anything that could confuse the CLI's flag parsing.

/**
 * What the spawned process is. Determines how `pty:create` resolves the binary
 * and what args/env we apply. `'shell'` is the legacy back-compat behavior
 * (defaults to `$SHELL`). The three `'claude-*'` kinds use the resolved `claude`
 * CLI from `./claude-cli` and either launch fresh (`claude`) or resume a
 * specific session by uuid (`claude --resume <uuid>`). Declared once in `src/shared/spawn-kind.ts`.
 */
export type PtyKind = SpawnKind

/**
 * Why a `pty:exit` fired (BUG-70 §3). `'park'` means the process was killed to
 * reclaim memory (`hibernateSession`) — a resource decision, not a lifecycle
 * outcome — and consumers must not treat it as a completion. Absent on the wire
 * means `'natural'` (back-compat with a stale preload/renderer pair).
 */
export type PtyExitReason = 'natural' | 'park'

/**
 * What an in-main observer learns when a session's PTY ends, read before the session's hook
 * state is dropped (Your move: a process that died mid-turn is a card).
 */
export interface PtyExitFact {
  sessionKey: string
  reason: PtyExitReason
  /** Harnu already removed the record: its own quit, the operator's close, a park. */
  removedFirst: boolean
  /** The folded hook state at the moment of exit. */
  taskState?: TaskState
  /** Epoch ms of the last Ctrl+C written to this PTY. */
  lastCtrlCAt?: number
  /** The directory the PTY ran in. */
  cwd?: string
  now: number
}

let ptyExitObserver: ((x: PtyExitFact) => void) | null = null

/** One observer of session PTY exits; `null` removes it. It never blocks or breaks an exit. */
export function setPtyExitObserver(fn: ((x: PtyExitFact) => void) | null): void {
  ptyExitObserver = fn
}

const ptyGoneListeners = new Set<() => void>()

/**
 * T24: hears every PTY that ended, a session's or a terminal's, once it has left
 * {@link livePtyFolders}. Unlike {@link setPtyExitObserver} it takes several listeners and no
 * session key. Returns the unsubscribe. A listener never blocks or breaks an exit.
 */
export function onPtyGone(fn: () => void): () => void {
  ptyGoneListeners.add(fn)
  return () => {
    ptyGoneListeners.delete(fn)
  }
}

function announcePtyGone(): void {
  for (const fn of ptyGoneListeners) {
    try {
      fn()
    } catch (err) {
      console.error('[pty] gone listener threw', err)
    }
  }
}

export interface CreateOpts {
  cwd?: string
  cols: number
  rows: number
  /** Default `'shell'` for back-compat. */
  kind?: PtyKind
  /**
   * Required when `kind === 'claude-resume'` / `'claude-fork'`: the session uuid
   * to resume (filename of the JSONL).
   *
   * OPTIONAL for `kind === 'claude-new'`, where it means the opposite — a uuid
   * the CALLER minted, emitted as `--session-id <uuid>` so the new session's
   * transcript lands at a filename the app already knows (T245: the review
   * companion needs to be able to hand its conversation to a `--resume` when the
   * operator promotes it to a working session). Absent ⇒ a bare `claude`, and
   * Claude picks the uuid itself, as every other new session does.
   */
  claudeSessionId?: string
  /**
   * The renderer's logical session key (its `liveTerminals` map key): a real
   * session uuid for resumes, a `synthetic-<uuid>` id for new/fork sessions.
   * When present, `pty:create` dedups against it (I1) and registers the spawned
   * ptyId under it. Omitted for plain `'shell'` PTYs.
   */
  sessionKey?: string
  /** Only honored when `kind === 'shell'`. Ignored otherwise. */
  cmd?: string
  /** Only honored when `kind === 'shell'`. Ignored otherwise. */
  args?: string[]
  /**
   * When true, spawns with `CLAUDE_CODE_NO_FLICKER=1` in the env, which switches
   * Claude to the alt-screen renderer and sidesteps the SIGWINCH scrollback
   * leak documented in `findings/04-pty-xterm-production.md` §4. Trade-off:
   * scrolling becomes single-line / less smooth. The env var is read by
   * Claude only at spawn time, so toggling mid-session has no effect on the
   * already-running process — the renderer must destroy + recreate the PTY
   * for the new value to take effect.
   */
  noFlicker?: boolean
  /**
   * One-shot per-session launch overrides from the New session dialog. Merged
   * on top of global + per-folder config (session wins) by `resolveClaudeBootArgs`.
   * Only meaningful for `claude-*` kinds; not persisted anywhere.
   */
  bootOverride?: ClaudeBootConfig
  /**
   * When true, this `claude-*` session is being spawned by an MCP agent (an
   * untrusted caller). Two security downgrades apply at spawn:
   *  1. `forceDowngradePermission` strips any permission-bypass flag the user's
   *     own `claude-boot.json` may carry (defense-in-depth — see `mcp/agent-boot.ts`).
   *  2. Harnu's app-managed `--mcp-config` is WITHHELD, so the agent gets NO
   *     Harnu MCP server (prevents a recursive Conductor).
   * Inert for `'shell'` kinds. Default `false`.
   */
  agentControlled?: boolean
  /**
   * T245: spawn this `claude-*` session READ-ONLY — Harnu's review companion, a
   * fresh stranger reading a diff the operator is about to approve. Two
   * downgrades apply at spawn, both AFTER the user's own Claude Boot scopes are
   * merged so no setting of theirs can undo them:
   *  1. `forceReadOnlyPermission` forces `--permission-mode plan`, hard-denies
   *     the file-writing tools, and scrubs the permission-bypass escape hatches.
   *  2. Harnu's app-managed `--mcp-config` is WITHHELD, same as
   *     {@link agentControlled}: a reviewer holding `create_session` /
   *     `create_worktree` could put an agent's hands on the very worktree it is
   *     forbidden to edit — the "one hop removed" write path the PRD names.
   *
   * Distinct from {@link agentControlled}, which is about an UNTRUSTED CALLER;
   * this is about a trusted caller asking for a deliberately weaker session.
   * Inert for `'shell'` kinds. Default `false`.
   */
  readOnly?: boolean
  /**
   * T247: the five scalars a read-only REVIEW companion is told about the review
   * it was opened beside — base + head commit SHAs, the head's readability
   * state, whether the folder is a repo at all, and the PR number when there is
   * one. Composed into `--append-system-prompt` by `review-corrective.ts` and
   * delivered as a system-prompt fragment, never as a user turn.
   *
   * Deliberately NOT `bootOverride`: this door is five scalars wide, so nothing
   * on the spec's normative exclusion list (CI state, PR/review state, counts, a
   * file list, the diff body, anything from `evidence`) can physically cross it,
   * and no caller can widen it by passing a richer object. `sanitizeCorrective`
   * re-narrows whatever arrives, so that is a property of MAIN rather than a
   * promise about the renderer.
   *
   * Absent ⇒ no orientation is composed at all. Only meaningful together with
   * {@link readOnly}: a future read-only pane that is not a review must not
   * inherit a review's orientation.
   */
  reviewCorrective?: ReviewCorrective
  /**
   * T123/T138: the mode the renderer resolved for this session (`Modes ▸`).
   * Resolves the mode's contract (`resolveModeContract`,
   * `extensions/extensions-loader.ts`) into the `--append-system-prompt`
   * preamble, alongside `HARNU_ORCHESTRATOR_DOC`. `string`, not the closed
   * `SessionModeId` union — an id may name a builtin OR an installed
   * extension's `contributes.modes` entry; either way an unknown/undefined
   * value degrades to no contract, never throws.
   */
  mode?: string
  /**
   * How the operator (or an explicit gesture) is waking this session (BUG-70
   * §4 park ledger). Defaults to `'unknown'` when omitted — today no caller
   * threads a real value through; the ledger mechanism is what this card
   * delivers, wiring the renderer's actual gestures through is a follow-up.
   */
  wakeGesture?: WakeGesture
  /**
   * T215: WHO caused this spawn — stamped at origin by the renderer, which is
   * the only layer that knows the gesture. `'agent'` for an MCP
   * `create_session` synthetic and for a board/manifest dispatch; `'operator'`
   * for "+ New session" and for a selection-driven resume of a cold transcript.
   *
   * Read back by `message_session` (`ownershipForSession`): an operator-owned
   * recipient is refused. Omitted ⇒ treated as `'operator'` (fail closed) — a
   * spawn path that forgets to stamp it must never silently open the
   * operator's own session to agent traffic.
   */
  spawnedBy?: SpawnOrigin
  /** T545 stp-11: main's own ticket for the one start it makes for an agent's request (`agent-start.ts`). */
  agentStart?: string
  /**
   * T545 D1: launch an agent client other than Claude Code (an experimental one the flag turned
   * on), through its adapter. Only with `kind: 'shell'` (the default), so the PTY is never parked
   * (D-3). With a `sessionKey` (T545 D2: a sidebar row of that client) it is deduped and indexed
   * under that key, which is also its `harnuSessionId`.
   */
  agent?: {
    provider: ProviderId
    /** Resume this native session instead of starting a new one. */
    resumeNativeId?: string
    /** T545 F5: start with a copy of this native session. */
    forkFromNativeId?: string
    model?: string
    effort?: string
    posture?: Posture
    /** T545 D3: a new session's first prompt (ignored on a resume). */
    prompt?: string
    /** T545 D5: a one-shot override of the client's launch options; checked against its catalog. */
    options?: unknown
  }
  /**
   * T474: register this PTY as an agent-addressable terminal. Only honored when
   * `kind === 'shell'`; the PTY still gets NO `sessionKey`, so hibernation, `pty:list`
   * and `livePtyDescriptors()` never see it. `terminalId` is the helper pane id.
   */
  terminal?: {
    terminalId: string
    /** Canonical folder path — the gate anchor. */
    folder: string
    origin: TerminalOrigin
    ownerSessionId?: string | null
    /**
     * Main-only: the record this one replaces was disconnected by the operator. Disconnect is
     * permanent for the terminal id, so the replacement is born disconnected (spec §6.4). The
     * `pty:create` handler builds this object itself, so a renderer can never set it.
     */
    disconnected?: boolean
  }
}

/** The identity of an agent client's PTY (T545 D1, E1). */
export interface AgentPtyIdentity {
  provider: ProviderId
  harnuSessionId: string
  nativeId: string | null
}

interface PtyRec {
  pty: IPty
  /** Rolling scrollback for replay on renderer re-adoption (I4). */
  ring: RingBuffer
  /** Total bytes ever flushed to the renderer, as tagged onto the last `pty:data`. */
  seq: number
  /** The last offset the window was sent (S-5b): behind `seq` while it was hidden. */
  given: number
  /** The document a chunk was last kept from. */
  withheldFrom?: string
  /** Logical session key (renderer's `liveTerminals` key). Absent for shells. */
  sessionKey?: string
  /**
   * T545 C4: the session key a close or a park read just before dropping the index entry. Their
   * `onExit` runs a tick later and can no longer resolve the key, but still routes
   * `session.ended` under it.
   */
  endedKey?: string
  /** T545 F5: Harnu's MCP server as this process holds it; its token ends with the process. */
  mcp?: HeldMcp
  /** What this PTY is, so `pty:list` can hand it back for re-adoption. */
  kind: PtyKind
  /** Current grid size, kept fresh on resize so adoption spawns at parity. */
  cols: number
  rows: number
  /**
   * Epoch ms this PTY was spawned (T119). Diagnostics + the focus fallback — NEVER an
   * eviction criterion on its own: the oldest session is usually the main orchestrator,
   * i.e. the last thing you'd want to kill. Coldness predicts disposability; age does not.
   */
  startedAt: number
  /**
   * Epoch ms of the last byte flushed to the renderer (T119) — the session's pulse.
   *
   * Safe as an activity signal because an IDLE `claude` emits ZERO bytes: measured over
   * 130 s of a parked prompt, 0 reads (spec §9 spike). If that ever changes, the sweep
   * stops firing and this is the first place to look.
   */
  lastActivityAt: number
  /**
   * T215: the spawn origin the renderer stamped ({@link CreateOpts.spawnedBy}).
   * Absent ⇒ `'operator'` at every read site (fail closed).
   */
  spawnedBy?: SpawnOrigin
  /** T363: the directory the PTY runs in — locates the repo whose missions it may own. */
  cwd: string
  /**
   * T616: the folder exactly as the skills stager keyed it (`opts.cwd`, which differs from `cwd`
   * when the folder is gone and the PTY fell back to an ancestor). Names the staged dir this
   * process uses as `--plugin-dir`, so the prune never removes it.
   */
  stageFolder: string
  /** Epoch ms of the last `\x03` the operator wrote: a Ctrl+C that ends a session is not a death. */
  lastCtrlCAt?: number
  /**
   * T545 D1: an agent client launched through its adapter; its exit routes `session.ended` here.
   * T545 E1: `nativeId` is null for a new session of a client that returns its own id, until its
   * first hook binds the row (`identity.bound`).
   */
  agent?: AgentPtyIdentity
  /** T545 F5: the conversations its terminal was on before `agent.nativeId`. */
  leftNativeIds?: Set<string>
  /** T545 stp-10: its terminal went to another one that the row did not follow (`terminalLeft`). */
  terminalLeft?: true
  /**
   * T257: the `--session-id` a `claude-new` spawn was handed, which is the sid its mod binding
   * reports. Lets the review selection find the PTY of a companion that has no binding yet.
   */
  claudeSessionId?: string
  /**
   * T480: why the PTY is paused. Each is a hold of its own in the host, so a renderer that drained
   * its queue cannot un-pause a PTY whose screen model is still behind, and vice versa (spec §5.5).
   */
  rendererPaused?: boolean
  modelPaused?: boolean
  /** The holds the host was last told of. */
  held?: Partial<Record<HoldSource, boolean>>
  /** The size the last `resized` mark applied: what a screen model built late takes. */
  applied: { cols: number; rows: number }
}

/**
 * A data link took over the renderer's flow control (or its document ended): the renderer's pause
 * is no longer main's to hold. The host holds the paused ids itself from the cutover on.
 */
export function clearRendererPauses(): void {
  for (const rec of ptys.values()) {
    if (rec.rendererPaused !== true) continue
    rec.rendererPaused = false
    applyFlow(rec)
  }
}

/** Tell the host of each backpressure reason that changed (T480). */
function applyFlow(rec: PtyRec): void {
  const held = (rec.held ??= {})
  const reasons: [HoldSource, boolean][] = [
    ['renderer', rec.rendererPaused === true],
    ['mainModel', rec.modelPaused === true]
  ]
  for (const [source, want] of reasons) {
    if (want === (held[source] === true)) continue
    held[source] = want
    try {
      if (want) rec.pty.pause(source)
      else rec.pty.resume(source)
    } catch {
      // ignore: the PTY is already gone
    }
  }
}

/**
 * The record-side effect of a synth→real migration (BUG-65). Applied to whatever
 * `PtyRec` (or a test double shaped like one) is bound to the ptyId being rekeyed.
 *
 * The rekey event IS the proof the transcript now exists on disk — it fires from
 * `reconcileSessionAdded`, driven by the chokidar `add` on the real JSONL — so
 * promoting `claude-new`/`claude-fork` to `claude-resume` here is sound: that is
 * precisely the fact `isParkable` (fleet-policy.ts) wants and could not previously
 * observe, since `kind` was otherwise frozen at spawn for the PTY's whole life.
 *
 * Pure (mutates only the passed-in record) so it's unit-testable without touching
 * electron/node-pty — same posture as `PtySessionIndex` and `buildPosixMissingDirNotice`.
 */
export function applyRekeyToRecord(
  rec: { sessionKey?: string; kind: PtyKind },
  toKey: string
): void {
  rec.sessionKey = toKey
  if (rec.kind === 'claude-new' || rec.kind === 'claude-fork') rec.kind = 'claude-resume'
}

/**
 * Per-PTY scrollback retained for replay on re-adoption (spec §4.2). 256 KiB
 * matches the renderer backpressure low/high watermarks — enough to repaint a
 * screenful-plus of TUI history without unbounded memory per session.
 */
const RING_CAP_BYTES = 256 * 1024

const ptys = new Map<string, PtyRec>()

/** The app window `pty:data` goes to; `registerPtyHandlers` sets it. */
let outputWindow: () => BrowserWindow | null = () => null

/**
 * Every PTY's output as the host sends it: coalesced, with its byte offset (`pty-host/core.ts`).
 * It goes into the ring and to the renderer.
 */
onOutput((id, data, seqEnd, fast, { deliver, prev }) => {
  const rec = ptys.get(id)
  if (!rec) return
  probeCopied(id, deliver)
  if (deliver) rec.given = seqEnd
  else rec.withheldFrom = hostLink.document() ?? undefined
  // Record into the ring + advance the cumulative seq BEFORE sending, so the
  // `seq` on the wire is the end offset of these bytes and `pty:replay` (which
  // flushes first) returns a snapshot whose seq exactly matches.
  rec.ring.push(data)
  rec.seq = seqEnd
  // T119: the session's pulse. An idle `claude` emits nothing, so a fresh stamp here
  // genuinely means "this session is doing something".
  rec.lastActivityAt = Date.now()
  // A hidden terminal's chunk stops here (S-5b). With a data link active the host sends the chunk
  // to the window itself; main keeps the copy either way.
  if (!deliver || !relaysPtyData()) return
  probeRelayed(id)
  outputWindow()?.webContents.send('pty:data', {
    id,
    data,
    seq: seqEnd,
    prev,
    ...(fast ? { fast } : {})
  })
})

/**
 * Injected provider for the app-managed `--mcp-config` argv (Harnu's own loopback
 * MCP server). Defaults to `[]` so the feature is OFF until the integrator wires
 * it via {@link setMcpArgsProvider}; the provider itself returns `[]` whenever
 * the MCP server pref is disabled (see `mcp/config-file.ts#appManagedMcpArgs`).
 * Prepended BEFORE the user's resolved Boot args for non-agent `claude-*` spawns
 * so a user `--mcp-config` can never displace Harnu's. Agent-controlled spawns
 * NEVER receive it (no recursive Conductor).
 */
let mcpArgsProvider: () => string[] = () => []

/** Wire the app-managed MCP argv provider (called once by the integrator). */
export function setMcpArgsProvider(fn: () => string[]): void {
  mcpArgsProvider = fn
}

/**
 * Missions v4 S-25 (BUG-253): the argv that gives ONE agent-spawned session the scoped verbs of its role
 * (`--mcp-config <0600 file holding its own credential>` + the `--allowedTools` of that role). The server
 * mints the credential and writes the file; this module only receives the argv, so the bearer is never
 * in a string the model, the argv or a log could carry. `[]` (the default, and the server being off)
 * means the session is spawned without a Harnu server, exactly as an agent-controlled spawn always was.
 */
let scopedMcpArgsProvider: (scope: Scope) => Promise<string[]> = async () => []

/** Wire the scoped-credential argv provider (called once by the MCP server's registration). */
/**
 * T545 D7: writes the `recipient` config that lets a client session read its own messages, for the
 * session's address; resolves undefined while the control server is off. Wired by the MCP server.
 */
let recipientConfigWriter: ((scope: Scope) => Promise<string | undefined>) | null = null

/** Wire the recipient-config writer (called once by the MCP server's registration). */
export function setRecipientConfigWriter(fn: (scope: Scope) => Promise<string | undefined>): void {
  recipientConfigWriter = fn
}

/** T545 F5: Harnu's MCP server for one launch of another client's session, and the end of its token. */
export interface ClientMcp {
  mcp: NonNullable<LaunchRequest['mcp']>
  /** The session's address, once it is known: what its calls are recorded as. */
  runsAs(address: string): void
  /** The token is refused from here on, also on a connection that is open. */
  end(): void
}

/** A {@link ClientMcp} as the PTY host keeps it, for the row that holds it. */
interface HeldMcp extends ClientMcp {
  /** What the token is narrowed to. Absent: all an ordinary client may do. */
  scope?: ClientScope
  /** The token still works. */
  live(): boolean
  /** The client started without the server. */
  leftOut(): boolean
}

/** The server for one launch, or why there is none. */
type ClientMcpProvider = (
  cwd: string,
  scope?: ClientScope,
  topics?: readonly GuideTopic[]
) => Promise<ClientMcp | NoVerbsWhy>
let clientMcpProvider: ClientMcpProvider = async () => 'server-off'

/** Wire the server that gives a client's session its credential (called once by the MCP server). */
export function setClientMcpProvider(fn: ClientMcpProvider): void {
  clientMcpProvider = fn
}

/** T545 F10: whether a key opens the messages sent to its session. */
const opensMessages = (scope?: ClientScope): boolean =>
  !!scope && verbsOf(scope).includes('message_read')

/** The credentials in use, by the row whose process holds each one. */
const clientMcps = new Set<{ provider: ProviderId; row: string; end(): void }>()

/**
 * What the key of another client's session opens, decided here alone. `none`: no key, where a Claude
 * session would not get the whole of Harnu's server either (a read-only one, one an automation's run
 * started, or a copy of one). `all`: what an ordinary client may do.
 */
async function clientKeyFor(
  opts: CreateOpts,
  agent: NonNullable<CreateOpts['agent']>,
  row: string,
  step?: StepScope
): Promise<ClientScope | 'all' | 'none'> {
  if (opts.readOnly) return 'none'
  // T545 F10: one an agent starts reads the messages sent to it, if its client receives them, and one of
  // a mission step (F7) does so beside the verbs of its step.
  if (step) {
    return (await manifestReceivesMessages(agent.provider)) ? { ...step, messages: true } : step
  }
  if (opts.spawnedBy === 'agent') {
    const receives = await manifestReceivesMessages(agent.provider)
    return receives ? { role: 'recipient', folder: opts.cwd ?? os.homedir() } : 'none'
  }
  if (opts.agentControlled) return 'none'
  await tickSessionsReady()
  const native = [agent.resumeNativeId, agent.forkFromNativeId].filter((n) => n !== undefined)
  const ids = [row, ...native, ...native.map((n) => sessionAddress(agent.provider, n))]
  return ids.some(isWithheldSession) ? 'none' : 'all'
}

/** T545 T122: the kind of guide a session with this key needs. */
const guideKindOf = (key: ClientScope | 'all' | 'none'): GuideKind =>
  key === 'all' ? 'all' : key === 'none' || key.role === 'recipient' ? 'messages' : 'step'

/** Harnu's server for a session of another client, under a key of the session's own, or why it has none. */
async function clientMcpFor(
  opts: CreateOpts,
  agent: NonNullable<CreateOpts['agent']>,
  row: string,
  step?: StepScope
): Promise<HeldMcp | NoVerbsWhy> {
  const key = await clientKeyFor(opts, agent, row, step)
  if (key === 'none') return 'unknown'
  const scope = key === 'all' ? undefined : key
  const topics = adapterFor(agent.provider).environmentTopics?.(guideKindOf(key))
  const given = await clientMcpProvider(opts.cwd ?? os.homedir(), scope, topics).catch(
    () => 'unknown' as const
  )
  if (typeof given === 'string') return given
  let leftOut = false
  const held = {
    provider: agent.provider,
    row,
    end() {
      clientMcps.delete(held)
      given.end()
    }
  }
  clientMcps.add(held)
  const mcp = {
    ...given.mcp,
    leftOut: () => {
      leftOut = true
      held.end()
    }
  }
  return {
    ...given,
    mcp,
    scope,
    live: () => clientMcps.has(held),
    leftOut: () => leftOut,
    end: () => held.end()
  }
}

export function setScopedMcpArgsProvider(fn: (scope: Scope) => Promise<string[]>): void {
  scopedMcpArgsProvider = fn
}

/**
 * Injected provider for the "Harnu self-awareness" preamble (T55): the environment
 * doc prepended to a `claude-*` session's `--append-system-prompt` when the feature
 * is enabled, or `''` when off. Defaults to `() => ''` (feature contributes nothing)
 * until the integrator wires it via {@link setHarnuPreambleProvider}. Sync so the
 * argv-build step can read it without an await. Applied to every `claude-*` kind
 * (new/resume/fork, agent AND non-agent branches); NEVER to `shell`.
 */
let harnuPreambleProvider: (clientDoc?: string) => string = () => ''

/**
 * Prompt files written for a pty's oversized `--*-system-prompt` values (see
 * `spillOversizedPromptArgs`), removed when that pty exits.
 */
const spilledPromptFiles = new Map<string, string[]>()

/**
 * `<userData>/session-prompts`. Never the OS temp directory: with a `--*-system-prompt-file` flag
 * Claude Code lists the directory above the file's own before its first paint, which took 6 s and
 * more in a `$TMPDIR` of 1.7 million entries (measured 2026-12-22, CLI 2.1.355).
 */
function spilledPromptDir(): string {
  return join(app.getPath('userData'), 'session-prompts')
}

async function spillPromptFile(ptyId: string, flag: string, text: string): Promise<string> {
  const dir = spilledPromptDir()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `${ptyId}${flag.replace(/^-+/, '-')}.md`)
  await writeFile(file, text, { encoding: 'utf8', mode: 0o600 })
  spilledPromptFiles.set(ptyId, [...(spilledPromptFiles.get(ptyId) ?? []), file])
  return file
}

function removeSpilledPromptFiles(ptyId: string): void {
  for (const file of spilledPromptFiles.get(ptyId) ?? []) rmSync(file, { force: true })
  spilledPromptFiles.delete(ptyId)
}

/**
 * Remove the prompt files a crash or a force quit left behind; the OS never clears userData.
 * Called at boot, before the first spawn: the single-instance lock makes this process the only one
 * on this userData, and no `claude` outlives the PTY host of the process that started it. A file
 * this process has handed to a live PTY is kept all the same.
 */
export function sweepSpilledPromptFiles(): void {
  const live = new Set([...spilledPromptFiles.values()].flat())
  try {
    const dir = spilledPromptDir()
    for (const name of readdirSync(dir)) {
      const file = join(dir, name)
      if (!live.has(file)) rmSync(file, { force: true })
    }
  } catch {
    // No directory yet, or one that cannot be read: nothing to sweep, and boot goes on.
  }
}

/** Wire the Harnu self-awareness preamble provider (called once by the integrator). */
export function setHarnuPreambleProvider(fn: (clientDoc?: string) => string): void {
  harnuPreambleProvider = fn
}

/**
 * Injected provider for the T92 per-session hook `--settings` blob JSON (points at
 * the live Hook Bridge). Returns `null` when injection is opted out or the bridge
 * isn't listening. Defaults to `() => null` (feature OFF) until wired via
 * {@link setHookSettingsProvider}. Sync so the argv-build step reads it without an
 * await. Applied to EVERY `claude-*` kind (agent and non-agent) via the pure
 * `injectHookSettings`, which composes with any user-provided `--settings`.
 * NEVER applied to `shell` kind. The blob carries the bridge token —
 * never log its value.
 */
let hookSettingsProvider: (opts?: HookSettingsBlobOptions) => string | null = () => null

/**
 * Wire the per-session hook-settings provider (called once by the integrator). T90 (A-1): a session an
 * automation run started asks for `runTools`, the run ledger's tool hooks.
 */
export function setHookSettingsProvider(
  fn: (opts?: HookSettingsBlobOptions) => string | null
): void {
  hookSettingsProvider = fn
}

/**
 * Injected provider for T217's bundled-skill argv: given the argv built so far and
 * the session's cwd, stage that folder's ENABLED bundled skills and append
 * `--plugin-dir <staged path>`. Returns the argv UNCHANGED when nothing is enabled
 * for the folder (the default) or when staging failed — so a default install spawns
 * byte-identical argv to before the feature existed.
 *
 * Defaults to a pass-through (feature OFF) until wired via
 * {@link setBundledSkillsArgsProvider}. Async because staging touches the disk;
 * the argv-build step is already async at this point. Applied to every `claude-*`
 * kind, agent and non-agent alike: the staged content is Harnu's OWN product asset,
 * so there is no `agentControlled` reason to withhold it. NEVER applied to
 * `shell` kind.
 */
let bundledSkillsArgsProvider: (args: string[], cwd: string) => Promise<string[]> = async (a) => a

/** Wire the bundled-skills argv provider (called once by the integrator). */
export function setBundledSkillsArgsProvider(
  fn: (args: string[], cwd: string) => Promise<string[]>
): void {
  bundledSkillsArgsProvider = fn
}

/**
 * T389: the companion mod's spawn provider — the second, unconditional `--plugin-dir` and the
 * spawn token. `null` (the default, and the answer whenever the mode is off, the CLI version is
 * unknown or too old, the machine is sideload-blocked or staging failed) leaves the spawn
 * exactly as it was. Same shape as {@link setBundledSkillsArgsProvider}; NEVER applied to `shell`.
 */
let companionSpawnProvider: CompanionSpawnProvider = async () => null

/** Wire the companion spawn provider (called once by the integrator). */
export function setCompanionSpawnProvider(fn: CompanionSpawnProvider): void {
  companionSpawnProvider = fn
}

/**
 * session key -> live ptyId. Source of truth for "1 session = 1 process"
 * (I1/I5). Survives renderer reloads because it lives in the main process;
 * the renderer's `liveTerminals` map does not. See the 2026-06-01 spec.
 */
const sessionIndex = new PtySessionIndex()

/**
 * T215 ownership ledger: `sessionKey → who caused its most recent spawn`.
 *
 * Kept ALONGSIDE the PTY record rather than only on it, because
 * `hibernateSession` deletes the record — and a parked session is precisely the
 * one `message_session` may need to wake, so reading the origin off a record
 * that no longer exists would refuse every parked recipient and make the whole
 * wake path dead code.
 *
 * Scoped to the app run, exactly like the parked set (`hibernation.ts`), and
 * for the same reason: after a restart the process is gone too, so an empty
 * ledger is a true negative. Overwritten on the next spawn of the same key; a
 * key is never cleared, so a park→wake round trip preserves it.
 */
const sessionSpawnOrigins = new Map<string, SpawnOrigin>()

/**
 * T545 D7 (plan D-4): the session keys whose process was launched with Harnu's message tool (a
 * `recipient` credential), so a client that reads a message body only through Harnu can be told one.
 * Stamped at spawn beside the spawn origin, carried across a rekey like it, and overwritten on the next
 * spawn of the key. A Claude session never needs it: its inbox holds the message itself.
 */
const sessionMessageTool = new Set<string>()

/**
 * Why the live or last process of `sessionKey` cannot read a message with Harnu's tool, or undefined when
 * it can. One that has the tool from its own server credential (T545 F10) loses it with that credential,
 * and once its terminal went to another conversation, where its client registers none of Harnu's tools.
 * Going back does not count: Codex drops a conversation that nothing followed for a minute, tools and
 * all, and Harnu cannot see that it did.
 */
export function messageToolGap(sessionKey: string): 'no-tool' | 'tool-lost' | 'moved' | undefined {
  if (!sessionMessageTool.has(sessionKey)) return 'no-tool'
  const rec = ptys.get(sessionIndex.getPtyId(sessionKey) ?? '')
  if (!rec?.mcp || !opensMessages(rec.mcp.scope)) return undefined
  if (!rec.mcp.live()) return 'tool-lost'
  return rec.leftNativeIds?.size || rec.terminalLeft ? 'moved' : undefined
}

/** Whether it can. */
export const launchedWithMessageTool = (sessionKey: string): boolean =>
  messageToolGap(sessionKey) === undefined

/**
 * T545 D7 (re-review of #563): the screen model of a session launched with Harnu's message tool, keyed
 * by ptyId. Opened at spawn, so it sees every byte the client prints (the alternate-screen switch
 * included). It never answers the terminal's queries: the PTY host's own model does. A message notice is
 * pasted only when this screen shows the client's composer empty. The parse runs in a worker thread
 * (`session-screens.ts`, performance contract P1); main only posts bytes.
 */
const sessionScreens = new Map<string, SessionScreen>()
const sessionScreenHost = createSessionScreens(() => {
  // Built by electron-vite as its own main entry, next to this bundle. `unref`: it never keeps the
  // app alive at quit.
  const w = new Worker(join(__dirname, 'session-screen-worker.js'))
  w.unref()
  return w as unknown as ScreenWorker
})

/** T545 D7: the screen model of a live session terminal, if it was launched with the message tool. */
export function sessionScreenFor(ptyId: string): SessionScreen | undefined {
  return ptys.has(ptyId) ? sessionScreens.get(ptyId) : undefined
}

/**
 * T545 D7 (third review of #563): operator writes to a session that has a screen model, counted as they
 * reach the PTY. A key not drawn yet is invisible on the screen; the notice guard compares this count
 * before each Enter and Ctrl+U so it never sends or erases one. Terminal replies are not keys.
 */
const sessionOperatorWrites = new Map<string, number>()

/** T545 D7: how many operator writes reached that session PTY so far. */
export function operatorWritesTo(ptyId: string): number {
  return sessionOperatorWrites.get(ptyId) ?? 0
}

function dropSessionScreen(ptyId: string): void {
  sessionScreens.get(ptyId)?.dispose()
  sessionScreens.delete(ptyId)
  sessionOperatorWrites.delete(ptyId)
}

/**
 * What a write from the window means to an agent client's session, whichever route it came by: the
 * IPC handler, or the host's note for one that went on the data port.
 */
function noteSessionWrite(rec: PtyRec, id: string, data: string): void {
  // T545 D7: a key the notice guard must not send or erase. Not counted: the emulator's replies to
  // the client's queries, and pointer motion reports (clicks and the wheel still count). A modified F3
  // (`ESC[1;5R`) has the shape of a cursor-position reply, so it is not counted either: one key, and
  // never text that could ride along with Enter.
  if (sessionScreens.has(id) && !isTerminalReply(data) && !isPointerMotion(data))
    sessionOperatorWrites.set(id, operatorWritesTo(id) + 1)
  // T545 E5 (plan D-4 (b)): for a client whose "no signal" clock starts at the first prompt, the
  // first Enter starts it. Only that client's PTYs are looked at; nothing of the input is kept.
  noteAgentInput(rec.agent, data)
}

/** T545 D7: the live terminal bound to a session key, or null. */
export function livePtyIdForSession(sessionKey: string): string | null {
  return sessionIndex.getPtyId(sessionKey) ?? null
}

/** T545 E1: the identity of the live agent PTY launched for Harnu's row `harnuSessionId`, or null. */
export function agentPtyIdentity(harnuSessionId: string): AgentPtyIdentity | null {
  for (const rec of ptys.values()) {
    if (rec.agent?.harnuSessionId === harnuSessionId) return { ...rec.agent }
  }
  return null
}

/**
 * T545 E1: a client that returns its own id is bound after its PTY exists, when its first hook posts
 * the id. The record learns it here. A row's binding is exact (ADR-0028 §2): the event names the row
 * Harnu launched, never a guess by folder or time.
 */
addRouterSink(({ provider, event }) => {
  if (event.type !== 'identity.bound') return
  for (const rec of ptys.values()) {
    const a = rec.agent
    if (!a || a.provider !== provider || a.harnuSessionId !== event.harnuSessionId) continue
    // T545 F5: with another launch of the row in flight, the id is that launch's, not this process's.
    const launching =
      a.nativeId === null
        ? launchingResumes.has(sessionAddress(provider, event.nativeId))
        : launchingHolders.has(a.harnuSessionId)
    if (launching || a.nativeId === event.nativeId) continue
    if (a.nativeId !== null) (rec.leftNativeIds ??= new Set()).add(a.nativeId)
    a.nativeId = event.nativeId
  }
})

/** T545 stp-10: its terminal went to another conversation, and the row stays. For this process's life. */
addRouterSink(({ provider, event }) => {
  if (event.type !== 'session.metadata.updated' || !event.metadata.terminalLeft) return
  for (const rec of ptys.values()) {
    const a = rec.agent
    if (a?.provider === provider && a.harnuSessionId === event.ref.harnuSessionId) {
      rec.terminalLeft = true
    }
  }
})

/** T545 F5: a session that lost its server runs no more, though its terminal may still be open. */
addRouterSink(({ provider, event }) => {
  if (event.type !== 'provider.error' || event.kind !== 'disconnected') return
  for (const held of [...clientMcps]) {
    if (held.provider === provider && held.row === event.ref.harnuSessionId) held.end()
  }
})

/**
 * T545 D7: write bytes Harnu itself chose into a live terminal (a message notice, through the guard in
 * `message-notice-guard.ts`). Not the operator's keystrokes: nothing here stamps their typing signal.
 * `unlessTyped`: the PTY host drops it when the window has just written something main has not heard of.
 */
export function writeHarnuBytes(ptyId: string, data: string, unlessTyped = false): void {
  const rec = ptys.get(ptyId)
  if (!rec) return
  if (unlessTyped) rec.pty.writeUnlessTyped(data)
  else rec.pty.write(data)
  // T545 E5: an Enter Harnu wrote can be a client's first prompt (its "no signal" clock).
  noteAgentInput(rec.agent, data)
}

/**
 * session key -> epoch ms the operator last selected it (T119). The renderer is the only
 * thing that knows about focus, so it pushes over `pty:touchFocus`.
 *
 * Deliberately separate from `PtyRec.lastActivityAt`: hibernation requires BOTH to be cold,
 * so a session that is unattended but still emitting (an agent working while you're at
 * lunch) is immune, and so is one you just opened but haven't driven yet.
 */
const lastFocusedAt = new Map<string, number>()

/**
 * The sessions on screen in the renderer (tabs shell S-2), pushed over `pty:setOnScreen`.
 * Never hibernation victims.
 */
const onScreen = new OnScreenSessions()

const SWEEP_INTERVAL_MS = 60_000
let sweepTimer: ReturnType<typeof setInterval> | null = null

/** Stop the hibernation sweep. Called from `before-quit`, beside `killAllPtys`. */
export function stopHibernationSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = null
  }
}

export function registerPtyHandlers(getWindow: () => BrowserWindow | null): void {
  // T389 P1W3: a PTY binding's `sessionKey` is whatever key the index holds for its ptyId right
  // now, so a `pty:rekey` below moves it without any bookkeeping of the companion's own.
  setCompanionSessionKeyResolver((owner) =>
    owner.kind === 'pty' ? (sessionIndex.getSessionKey(owner.ptyId) ?? null) : null
  )
  setCompanionSpawnKindResolver((owner) =>
    owner.kind === 'pty' ? (ptys.get(owner.ptyId)?.kind ?? null) : null
  )
  // T389 P4W3: a tokenless claim for a session Harnu spawned (live or parked) is UNAUTHORIZED.
  setCompanionSessionOwnedResolver((sid) => sessionOwnedByHarnu(sid))
  outputWindow = getWindow

  /**
   * Project the live PTY table into the pure policy's input shape (T119).
   *
   * `isSelected` comes from the tracked on-screen set (`onScreen`) rather than a global reach —
   * keeping `evaluateFleet` honest about everything it depends on. Sessions with no
   * `sessionKey` (plain split-terminal shells) are omitted: they have no transcript, so
   * there is nothing to resume them from.
   */
  function fleetSnapshot(): LiveSession[] {
    const states = getTaskStates()
    const out: LiveSession[] = []
    for (const rec of ptys.values()) {
      if (!rec.sessionKey) continue
      out.push({
        sessionKey: rec.sessionKey,
        kind: rec.kind,
        taskState: states.get(rec.sessionKey) ?? null,
        lastFocusedAt: lastFocusedAt.get(rec.sessionKey) ?? rec.startedAt,
        lastActivityAt: rec.lastActivityAt,
        isSelected: onScreen.has(rec.sessionKey),
        // The Approval Inbox lives outside pty.ts. A session blocked on a confirm is
        // `needs-input` in the hook FSM, which is NOT in the immunity list — parking it
        // is safe (the confirm is re-raised on resume). Wired as `false` deliberately,
        // not forgotten; revisit if a confirm is ever found to be lost on wake.
        hasPendingApproval: false
      })
    }
    // T363: never park an active mission's owner while one of its children is live.
    const owners = missionOwnersWithLiveChildren(
      [...ptys.values()].flatMap((r) =>
        r.sessionKey ? [{ sessionKey: r.sessionKey, cwd: r.cwd }] : []
      )
    )
    for (const s of out) if (owners.has(s.sessionKey)) s.ownsLiveMission = true
    return out
  }

  /**
   * Park a session: kill the process, flag it, drop the renderer's terminal.
   *
   * The conversation is NOT lost — it lives in the JSONL, and the next `activate()` takes
   * the existing `claude-resume` path, indistinguishable from opening a cold disk session.
   * That is why this needs no new resume machinery.
   */
  function hibernateSession(sessionKey: string): void {
    const ptyId = sessionIndex.getPtyId(sessionKey)
    if (!ptyId) return
    const rec = ptys.get(ptyId)
    if (!rec) return
    rec.mcp?.end()
    release(ptyId)
    // BUG-70 §3.1: tag BEFORE `.kill()` — `onExit` can fire on a later tick, and
    // by then `sessionIndex.getSessionKey(ptyId)` returns undefined (the index
    // entry is removed below), so the ptyId is the only surviving identifier.
    markParking(ptyId)
    try {
      rec.pty.kill()
    } catch {
      // Defensive: a failed kill can't leave a permanent tag that would
      // mislabel a later natural exit of a reused id.
      clearParking(ptyId)
    }
    ptys.delete(ptyId)
    dropSessionScreen(ptyId)
    rec.endedKey = sessionKey
    sessionIndex.removeByPtyId(ptyId)
    pruneTaskState(sessionKey)
    lastFocusedAt.delete(sessionKey)
    markHibernated(sessionKey, rec.stageFolder)
    recordPark(sessionKey, Date.now())
    // `ptyId`: the terminal this park ended, so a pane already showing a woken one is left alone.
    getWindow()?.webContents.send('pty:hibernated', { sessionKey, ptyId })
  }

  parkSessionImpl = hibernateSession

  /**
   * Run the policy for one trigger and park whatever it names. Reads the persisted
   * policy (T127 S4) on every call rather than caching it, so an edit in Settings
   * takes effect on the very next cap/sweep check — no restart.
   */
  function runPolicy(trigger: Trigger): string[] {
    const victims = evaluateFleet(fleetSnapshot(), Date.now(), getPolicy(), trigger)
    for (const key of victims) hibernateSession(key)
    return victims
  }

  // T474: main spawns agent terminals itself, so `createTerminalPty` needs the same deps the
  // IPC handler injects.
  const deps: CreatePtyDeps = { getWindow, runPolicy }
  ptyDeps = deps

  // The agent-origin `terminal` is main's own door (`createTerminalPty`): the renderer can never
  // register one. What it MAY do (T481) is say that the shell pane it is opening is a terminal,
  // so the registry knows the OPERATOR's terminal. Main decides the rest: the origin is always
  // `operator`, and the folder is where the PTY actually runs (`cwd`), never a renderer claim.
  // An id the registry holds is refused — unless it is a dead operator record (see
  // `reusableOperatorRecord`), which is what a pane restored after a window reload finds.
  ipcMain.handle('pty:create', async (_e, opts: CreateOpts): Promise<string> => {
    const named = opts.terminal
    let terminal: CreateOpts['terminal'] | undefined
    if (
      // Refused below, so the record of the shell this id had is not touched.
      !isPtyHostDown() &&
      (opts.kind ?? 'shell') === 'shell' &&
      named &&
      typeof named.terminalId === 'string' &&
      named.terminalId !== '' &&
      typeof opts.cwd === 'string' &&
      opts.cwd !== ''
    ) {
      const held = terminalRegistry.get(named.terminalId)
      if (!held || reusableOperatorRecord(held)) {
        if (held) {
          // T484 F1: the shell behind this id is being replaced; an approval for the old one
          // must not carry over. (The Deny cooldown deliberately does.)
          terminalLeases.revoke(held.terminalId)
          terminalRegistry.forget(held.terminalId)
          dropScreenModel(held.terminalId)
        }
        terminal = {
          terminalId: named.terminalId,
          folder: await normalizeFolderPath(opts.cwd),
          origin: 'operator',
          ownerSessionId: null,
          // T487 F1: a pane restored under a Disconnected id must stay Disconnected, or a window
          // reload would hand every agent its access back.
          ...(held?.disconnected ? { disconnected: true } : {})
        }
      }
    }
    return createPty({ ...opts, terminal }, deps)
  })

  ipcMain.on('pty:write', (_e, id: string, data: string, operator?: boolean) => {
    const rec = ptys.get(id)
    if (!rec) return
    // The bookkeeping a write leaves in main (registry stamp, typing signal, Ctrl+C time): the same
    // one the host's note runs for a write that went on the data port.
    applyWriteNote(
      { registry: terminalRegistry, typing: operatorTyping, rec },
      id,
      data,
      Date.now()
    )
    noteSessionWrite(rec, id, data)
    // The echo of an operator key skips the coalesce: the host opens its window before the write.
    rec.pty.write(data, operator === true)
  })

  // What the window wrote or resized on the data port, as the host accepted it (S-4a): the same
  // bookkeeping as the two IPC handlers, with the host's time for a write.
  onNote((note) => {
    const rec = ptys.get(note.id)
    if (!rec) return
    if (note.kind === 'write') {
      probeWrote(note.id, note.data, note.operator, note.at)
      applyWriteNote(
        { registry: terminalRegistry, typing: operatorTyping, rec },
        note.id,
        note.data,
        note.at
      )
      noteSessionWrite(rec, note.id, note.data)
    } else {
      applyResizeNote({ registry: terminalRegistry, rec }, note.id, note.cols, note.rows)
    }
  })

  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => {
    const rec = ptys.get(id)
    if (!rec) return
    const { cols: safeCols, rows: safeRows } = applyResizeNote(
      { registry: terminalRegistry, rec },
      id,
      cols,
      rows
    )
    // The screen model resizes when the host's `resized` mark reaches its place in the output.
    rec.pty.resize(safeCols, safeRows)
  })

  /**
   * BUG-69: the ONE way to park a session, used by both the manual "Park now"
   * action and (indirectly, via `runPolicy`) the automatic sweep/cap. Delegates
   * to `hibernateSession`, which kills + flags + broadcasts as a single
   * transaction — no separate flag-only path can leave the flag set without the
   * renderer's terminal actually disposed. An unknown/dead sessionKey is a
   * no-op (`hibernateSession` returns early), not a throw.
   */
  ipcMain.handle('pty:park', (_e, sessionKey: string): void => {
    hibernateSession(sessionKey)
  })

  ipcMain.on('pty:destroy', (_e, id: string) => {
    destroyPty(id)
  })

  // How a window draws a terminal: the PTY host's screen models report it to programs.
  ipcMain.on('pty:theme', (_e, looks: unknown) => {
    const colors = (looks as { colors?: unknown } | null)?.colors
    if (typeof colors !== 'object' || colors === null) return
    setTerminalLooks(looks as TerminalLooks)
  })

  ipcMain.on('pty:cancelCreate', (_e, sessionKey: string) => {
    for (const launch of preparingLaunches) if (launch.key === sessionKey) launch.cancelled = true
  })

  // Renderer-driven backpressure (T-3.6 wires the watermark math).
  ipcMain.on('pty:flow:pause', (_e, id: string) => {
    const rec = ptys.get(id)
    if (!rec) return
    rec.rendererPaused = true
    applyFlow(rec)
  })

  ipcMain.on('pty:flow:resume', (_e, id: string) => {
    const rec = ptys.get(id)
    if (!rec) return
    rec.rendererPaused = false
    applyFlow(rec)
  })

  // Re-key the session index when a synthetic session migrates to its real
  // uuid (reconcileSessionAdded in the renderer). Without this, the dedup in
  // `pty:create` would miss the resume of the now-real session and clone it
  // (2026-06-01 spec §6).
  ipcMain.on('pty:rekey', (_e, fromKey: string, toKey: string) => {
    // Resolve the ptyId from the OLD key BEFORE `sessionIndex.rekey` moves the
    // binding — after that call `fromKey` no longer resolves to anything.
    const ptyId = sessionIndex.getPtyId(fromKey)
    sessionIndex.rekey(fromKey, toKey)
    moveTaskState(fromKey, toKey)
    moveSessionSignal(fromKey, toKey)
    markSessionLive(toKey) // a synthetic session just got its real transcript id
    // Carry the focus stamp across the synth→real migration, or the freshly-migrated
    // session would look like it had never been focused and become an instant victim.
    const focused = lastFocusedAt.get(fromKey)
    if (focused !== undefined) {
      lastFocusedAt.delete(fromKey)
      lastFocusedAt.set(toKey, focused)
    }
    onScreen.rekey(fromKey, toKey)
    // T215: carry the ownership marker across the migration too. The renderer
    // preserves it on the session entry, but this ledger is keyed by session
    // key — leaving it behind on the dead synthetic id would make an
    // agent-dispatched session look operator-owned the moment its JSONL lands.
    moveOrigin(fromKey, toKey, ptyId)
    // T545 D7: the message-tool stamp follows the same key.
    if (sessionMessageTool.delete(fromKey)) sessionMessageTool.add(toKey)
    // BUG-65: the index moved, but every enumeration path (fleetSnapshot, pty:list,
    // livePtyDescriptors) reads `rec.sessionKey`/`rec.kind` off the PTY record itself,
    // not the index. Without this, those paths go on reporting the stale synthetic key
    // and the frozen spawn-time kind for the PTY's entire remaining life, so hibernation
    // can never see or reach it (fleetSnapshot names it by a key sessionIndex no longer
    // recognizes) — and the System Monitor keeps showing `synthetic-<uuid>` forever.
    const rec = ptyId ? ptys.get(ptyId) : undefined
    if (rec) applyRekeyToRecord(rec, toKey)
    // BUG-296: the transcript of this synthetic row exists now. A card the drain or the board
    // dispatched has no other report of it (only agent-controlled rows are reported materialized).
    if (ptyId) noteSessionRekey(fromKey, toKey, rec?.stageFolder ?? '')
    // T474: a terminal that named the synthetic session as its owner now names the real one.
    terminalRegistry.rekeyOwner(fromKey, toKey)
    // T389 P1W3: the binding of this PTY now reads the new key; a claim for it is satisfied.
    if (ptyId) companionHost.notifySessionKeyChange({ kind: 'pty', ptyId })
    // T545 C4: the row reached its transcript, so its `identity.bound` is spent. Dropped here so a
    // reloaded renderer never pulls it back and serves it ahead of a later claim for that id.
    releaseAdapterBinding(fromKey)
    if (rec?.agent) rekeyAgentRow(rec.agent, fromKey, toKey, rec.leftNativeIds?.has(toKey) === true)
  })

  /**
   * T545 F5: an agent's row moved. What its adapter told of it moves too, now (its state already did, in
   * `pty:rekey`): the renderer asks `hooks:stateFor` right after. The router knows the row by the id it
   * was launched with, which is not always the key it leaves. A terminal that went on with another
   * conversation meanwhile is bound again, at the row's new key.
   */
  function rekeyAgentRow(
    agent: AgentPtyIdentity,
    fromKey: string,
    toKey: string,
    toOneItLeft: boolean
  ): void {
    rekeyAdapterTelemetry(fromKey, toKey)
    const { provider, harnuSessionId, nativeId } = agent
    releaseAdapterBinding(harnuSessionId)
    if (!toOneItLeft || nativeId === null || nativeId === toKey) return
    routeAdapterEvent(provider, {
      ref: { harnuSessionId, nativeId },
      at: Date.now(),
      type: 'identity.bound',
      harnuSessionId,
      nativeId
    })
  }

  /**
   * T545 stp-11: an origin belongs to the conversation its process was started for. One the operator opens in
   * that terminal (`/resume`, `/new`) is theirs, unless Harnu knows better. Claude Code's moves with the row.
   */
  function moveOrigin(fromKey: string, toKey: string, ptyId: string | undefined): void {
    const origin = sessionSpawnOrigins.get(fromKey)
    const rec = ptyId ? ptys.get(ptyId) : undefined
    const [startedFor = rec?.agent?.nativeId] = rec?.leftNativeIds ?? []
    if (!rec?.leftNativeIds?.has(fromKey)) sessionSpawnOrigins.delete(fromKey)
    if (rec && startedFor) {
      sessionSpawnOrigins.set(startedFor, rec.spawnedBy ?? 'operator')
      if (!sessionSpawnOrigins.has(toKey)) sessionSpawnOrigins.set(toKey, 'operator')
    } else if (origin !== undefined) sessionSpawnOrigins.set(toKey, origin)
  }

  /** The operator showed this session (T119). Feeds the LRU's focus axis. */
  ipcMain.on('pty:touchFocus', (_e, sessionKey: string) => {
    lastFocusedAt.set(sessionKey, Date.now())
  })

  /**
   * The sessions on screen (tabs shell S-2): every one a session host shows. The policy never
   * parks them. Sent whole, before any create the change leads to.
   */
  ipcMain.on('pty:setOnScreen', (_e, keys: unknown) => {
    if (!Array.isArray(keys)) return
    onScreen.set(keys.filter((k): k is string => typeof k === 'string'))
  })

  // Enumerate live PTYs that carry a logical session key, so a freshly-mounted
  // renderer can re-adopt them instead of spawning duplicates (I4/I5). Shell
  // PTYs (no sessionKey) are omitted — only Claude sessions are re-adopted.
  ipcMain.handle('pty:list', async () => {
    const out: Array<{
      sessionKey: string
      ptyId: string
      kind: PtyKind
      cols: number
      rows: number
    }> = []
    for (const [id, rec] of ptys) {
      if (!rec.sessionKey) continue
      out.push({
        sessionKey: rec.sessionKey,
        ptyId: id,
        kind: rec.kind,
        cols: rec.cols,
        rows: rec.rows
      })
    }
    return out
  })

  // Every live PTY, sessions or not: a new document hides those it shows nothing of (S-5b).
  ipcMain.handle('pty:ids', async () => [...ptys.keys()])

  // Resolve a logical session key to its live ptyId (or null when no PTY is
  // bound). Lets the MCP server / fleet view address a session's process
  // without enumerating `pty:list`. Source of truth is the PtySessionIndex.
  ipcMain.handle('pty:idForSession', async (_e, sessionKey: string): Promise<string | null> => {
    return sessionIndex.getPtyId(sessionKey) ?? null
  })

  // Drain any pending coalesce buffer, then return the ring-buffer snapshot and
  // the cumulative byte offset (`seq`) it ends at. The renderer writes `data`
  // to repaint scrollback and uses `seq` to drop any live chunks it queued
  // during adoption that are already inside the snapshot (exact dedup — see
  // dedupeAfterSeq / spec §4.1). Returns empty for an unknown/dead ptyId.
  ipcMain.handle('pty:replay', async (_e, ptyId: string) => {
    const empty = { data: '', seq: 0 }
    if (!ptys.has(ptyId)) return empty
    return new Promise<{ data: string; seq: number }>((resolve) => {
      // Everything here runs while the host's `flushed` is handled, so no output lands between the
      // snapshot, its `seq` and the handover below.
      flush(ptyId, () => {
        const rec = ptys.get(ptyId)
        if (!rec) return resolve(empty)
        const snapshot = { data: rec.ring.snapshot(), seq: rec.seq }
        // T480 handover (spec §5.4): from this synchronous instant a renderer xterm exists and
        // receives every later byte live, so it answers their queries. Bytes up to `snapshot.seq`
        // were fed to the screen model while it was the answerer; the adopting pane drops the
        // replies its own xterm makes while parsing them.
        if (terminalRegistry.hasPty(ptyId)) {
          const tid = terminalRegistry.getByPtyId(ptyId)?.terminalId
          if (tid) terminalRegistry.setRendererAttached(tid, true)
        }
        resolve(snapshot)
      })
    })
  })

  // Same snapshot, but keyed by sessionKey instead of ptyId — the Fleet status
  // board (fleet-status-board spec §4.2) shows a session's last PTY line without
  // knowing its ptyId. Resolve via the PtySessionIndex; fail-safe to empty for a
  // session with no live PTY (board falls back to a one-line card).
  ipcMain.handle('pty:replayForSession', async (_e, sessionKey: string) => {
    const empty = { data: '', seq: 0 }
    const ptyId = sessionIndex.getPtyId(sessionKey)
    if (!ptyId || !ptys.has(ptyId)) return empty
    return new Promise<{ data: string; seq: number }>((resolve) => {
      flush(ptyId, () => {
        const rec = ptys.get(ptyId)
        resolve(rec ? { data: rec.ring.snapshot(), seq: rec.seq } : empty)
      })
    })
  })

  // T119 sweep. The cap only fires when the fleet GROWS — open five sessions, walk away for
  // three hours, and nothing spawns, so nothing is evaluated and ~2 GB sits idle. That is the
  // actual zombie. This catches the decay case.
  //
  // It MUST live in main: a renderer timer is throttled when the window is backgrounded,
  // which is exactly when sessions go cold and the sweep matters most.
  stopHibernationSweep()
  sweepTimer = setInterval(() => {
    runPolicy('sweep')
  }, SWEEP_INTERVAL_MS)
}

/**
 * The quit's cleanup of every PTY and the session of each (typing-path S-3b-2, AC-8): posts it to the host
 * first and sweeps from main when the host does not answer. Prunes the task state of the sessions it ended, after
 * the caller has read the working ones. Never rejects.
 */
export async function quitPtys(): Promise<void> {
  cancelPreparingLaunches()
  for (const held of [...clientMcps]) held.end()
  const ended = [...ptys.keys()]
  try {
    await cleanupPtys()
  } finally {
    for (const id of ended) {
      const key = sessionIndex.getSessionKey(id)
      if (key) pruneTaskState(key)
    }
    ptys.clear()
    sessionScreenHost.close()
  }
}

export function killAllPtys(): void {
  cancelPreparingLaunches()
  killAll()
  for (const id of ptys.keys()) {
    const key = sessionIndex.getSessionKey(id)
    if (key) pruneTaskState(key)
  }
  ptys.clear()
  sessionScreenHost.close()
}

/**
 * The set of logical session keys with a live PTY — the liveness signal for the
 * MCP task-state filter (T13/BUG-1 backstop). A hook FSM state whose session key
 * is absent here is stale (the process is gone) and must not be disclosed.
 */
export function liveSessionKeys(): ReadonlySet<string> {
  return sessionIndex.liveKeys()
}

/**
 * The current session key for a possibly re-keyed one (BUG-197): a roadmap card can still hold a
 * `synthetic-…` id (its transcript never landed, or the app restarted before it was moved to the real
 * one), so the WIP liveness check follows the alias to the real key. Identity when never re-keyed.
 */
export function resolveSessionAlias(sessionKey: string): string {
  return sessionIndex.resolveAlias(sessionKey)
}

/**
 * The parking transaction `registerPtyHandlers` owns (`hibernateSession`), reachable from the Cleanup
 * guided "Close session and remove". Parking keeps the conversation on disk; only the process goes.
 * `false` when handlers are not registered yet or Harnu holds no live process for the key.
 */
let parkSessionImpl: ((sessionKey: string) => void) | null = null
export function parkSessionByKey(sessionKey: string): boolean {
  if (!parkSessionImpl || !sessionIndex.has(sessionKey)) return false
  parkSessionImpl(sessionKey)
  return true
}

/**
 * T257: the PTY id of the live `claude-new` spawn that was handed this `--session-id`, or `null`.
 * The review companion is addressed by that id (it has no session key), and a refused send needs
 * its PTY to read why the Harnu mod never joined.
 */
export function ptyIdForClaudeSession(sid: string): string | null {
  for (const [id, rec] of ptys) if (rec.claudeSessionId === sid) return id
  return null
}

/**
 * Foreground process name of a live session's pty (A2 `match.process` — W6.1).
 * Resolves the session key → its ptyId → the node-pty pid → the terminal's
 * foreground `comm`. `null` for an unknown session, a dead pty, or non-Linux.
 * Injected into the screen detector so it can classify weak-identity agents.
 */
export function foregroundProcessForSession(sessionKey: string): string | null {
  const ptyId = sessionIndex.getPtyId(sessionKey)
  if (ptyId === undefined) return null
  const rec = ptys.get(ptyId)
  if (rec === undefined) return null
  return foregroundProcessName(rec.pty.pid)
}

// ---- T215: the peer-messaging seam (spec §2.2, §3.2a, §3.4) ----------------
//
// Every export below reuses the EXACT `sessionKey → ptyId → rec.pty.pid` walk
// `foregroundProcessForSession` already performs. There is no new registry, no
// `/proc` tree walk, and no child hop: `node-pty` `exec`s the resolved binary,
// so `rec.pty.pid` IS the pid the CLI names its socket after (spec §2.1 —
// verified live: Harnu's `claude` processes are direct children of Harnu and each
// socket is `<that pid>.sock`).

/**
 * The live pid behind a session key, or `null` when Harnu holds no process for
 * it. This is the ONLY addressing source `message_session` uses — which is also
 * why the recipient scope is structurally enforced by the addressing itself
 * (spec §3.2a): a `claude` Harnu did not spawn can never appear in this index.
 */
export function pidForSession(sessionKey: string): number | null {
  const ptyId = sessionIndex.getPtyId(sessionKey)
  if (ptyId === undefined) return null
  return ptys.get(ptyId)?.pty.pid ?? null
}

/**
 * The T215 recipient predicate, evaluated against live main-process state:
 * `sessionIndex.has(key) || isHibernated(key)`. See `harnuOwnsSession`'s doc in
 * `messaging-socket.ts` for why both arms are causal proof rather than
 * heuristics, and why neither the board nor the in-flight registry is consulted.
 */
export function sessionOwnedByHarnu(sessionKey: string): boolean {
  return harnuOwnsSession(sessionIndex.has(sessionKey), isHibernated(sessionKey))
}

/**
 * Who started this session, or `undefined` when Harnu does not know, as after a restart. The caller
 * decides what that means: nobody takes it for an agent's (T215, T545 stp-11).
 */
export function spawnOriginForSession(sessionKey: string): SpawnOrigin | undefined {
  return sessionSpawnOrigins.get(sessionKey)
}

/** Main-process waiters parked on a `pty:sessionReady` for a given session key. */
const sessionReadyWaiters = new Map<string, Set<() => void>>()

/** Settle every waiter for `sessionKey` (called from the `pty:create` ready send). */
function resolveSessionReadyWaiters(sessionKey: string): void {
  const waiters = sessionReadyWaiters.get(sessionKey)
  if (!waiters) return
  sessionReadyWaiters.delete(sessionKey)
  for (const fn of waiters) fn()
}

/**
 * Resolve once this session key has a live PTY — i.e. once `pty:create` has
 * registered it and announced `pty:sessionReady` (T215 §3.4's ack).
 *
 * Resolves `true` immediately when the key is ALREADY live (the wake raced us
 * and won), `false` on timeout. A timeout must be reported as `WAKE_TIMEOUT`
 * with the message NOT sent — never a silent drop and never a retry loop that
 * could put a second process on one transcript.
 */
export function waitForSessionReady(sessionKey: string, timeoutMs: number): Promise<boolean> {
  if (sessionIndex.has(sessionKey)) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let settled = false
    const done = (value: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sessionReadyWaiters.get(sessionKey)?.delete(onReady)
      resolve(value)
    }
    const onReady = (): void => done(true)
    const timer = setTimeout(() => done(false), timeoutMs)
    const existing = sessionReadyWaiters.get(sessionKey)
    if (existing) existing.add(onReady)
    else sessionReadyWaiters.set(sessionKey, new Set([onReady]))
  })
}

/** One live PTY, projected for the System Monitor (T127). Read-only. */
export interface LivePtyDescriptor {
  ptyId: string
  sessionKey: string
  /** The shell/`claude` pid itself — the root the monitor walks `/proc` from. */
  pid: number
  kind: FleetKind
  /** Epoch ms this PTY was spawned. */
  startedAt: number
  /** Epoch ms of the last byte flushed to the renderer — the session's pulse. */
  lastActivityAt: number
  /** Epoch ms the operator last selected this session. Falls back to `startedAt`. */
  lastFocusedAt: number
  /** Whether a session host in the renderer shows it (on screen, tabs shell S-2). */
  isSelected: boolean
  /** The hook FSM's live claim, or `null` when no hook has reported yet. */
  taskState: FleetTaskState
}

/**
 * Read-only snapshot of every live Claude session's PTY (T127). Feeds the
 * System Monitor's Sessions group, joined by the caller with `hibernatedKeys()` for
 * the parked rows — per the feature's hard rule (spec §2), this reads only the
 * in-memory `ptys` map + the same in-memory state `fleetSnapshot()` already reads
 * (`lastFocusedAt`, `onScreen`, the hook-bridge task states), never disk.
 *
 * Mirrors `pty:list`'s sessionKey filter: a plain shell (split terminal) carries no
 * `sessionKey` and is omitted — the monitor is Chrome-task-manager style over the
 * FLEET, not every split terminal.
 */
export function livePtyDescriptors(): LivePtyDescriptor[] {
  const states = getTaskStates()
  const out: LivePtyDescriptor[] = []
  for (const [id, rec] of ptys) {
    if (!rec.sessionKey) continue
    out.push({
      ptyId: id,
      sessionKey: rec.sessionKey,
      pid: rec.pty.pid,
      kind: rec.kind,
      startedAt: rec.startedAt,
      lastActivityAt: rec.lastActivityAt,
      lastFocusedAt: lastFocusedAt.get(rec.sessionKey) ?? rec.startedAt,
      isSelected: onScreen.has(rec.sessionKey),
      taskState: states.get(rec.sessionKey) ?? null
    })
  }
  return out
}

/**
 * T616: every folder a running PTY's staged skills dir is keyed on (the folder as handed to the
 * stager, plus the directory it actually runs in). The staged-skills prune never removes these.
 */
export function livePtyFolders(): string[] {
  const out = new Set<string>()
  for (const rec of ptys.values()) {
    out.add(rec.stageFolder)
    out.add(rec.cwd)
  }
  return [...out]
}

/**
 * Kill one PTY and drop it: the body of `pty:destroy`, shared with {@link closeTerminalPty}.
 * A no-op for an unknown id. Returns the raw output the PTY had produced (what a tombstone
 * keeps), or `undefined` when there was nothing to destroy.
 */
function destroyPty(id: string): string | undefined {
  const rec = ptys.get(id)
  if (!rec) return undefined
  rec.mcp?.end()
  // Output the host has not sent yet (at most one coalesce window) is not in this snapshot.
  release(id)
  const output = rec.ring.snapshot()
  // T474: the exit that follows is the operator's close, not a natural end. Must be set
  // BEFORE kill() — onExit reads it.
  const closingTerminal = terminalRegistry.getByPtyId(id)?.terminalId
  if (closingTerminal) terminalLeases.revoke(closingTerminal)
  terminalRegistry.markClosing(id)
  try {
    rec.pty.kill()
  } catch {
    // already dead
  }
  ptys.delete(id)
  dropSessionScreen(id)
  const destroyedKey = sessionIndex.getSessionKey(id)
  if (destroyedKey) pruneTaskState(destroyedKey)
  // T545 C4: `onExit` runs after the index entry below is gone; it routes `session.ended` by this.
  rec.endedKey = destroyedKey
  sessionIndex.removeByPtyId(id)
  return output
}

/**
 * T481: whether a held record may be replaced by a new registration under the same id. Only an
 * OPERATOR record whose PTY is gone — an exited tombstone, or one whose ptyId is no longer live.
 * That is what a helper pane restored after a window reload leaves behind: `beforeunload` destroys
 * the old PTY, and `helpers.json` brings the pane back under the same id. An agent-origin record
 * and any running record are never replaced, so the renderer cannot take over a live terminal.
 */
function reusableOperatorRecord(rec: {
  origin: TerminalOrigin
  state: 'running' | 'exited'
  ptyId: string
}): boolean {
  return rec.origin === 'operator' && (rec.state === 'exited' || !ptys.has(rec.ptyId))
}

/**
 * The headless screen model of one PTY (spec §5). Its write backlog pauses the PTY, exactly as for
 * an agent terminal born with its model. It answers no query: the PTY host's own model does.
 */
function buildScreenModel(rec: PtyRec, cols: number, rows: number): ScreenModel {
  return new ScreenModel({
    cols,
    rows,
    onBacklog: (over) => {
      rec.modelPaused = over
      applyFlow(rec)
    }
  })
}

/**
 * T481 (spec §5.2): the screen model of a terminal an agent is allowed to read, built on demand.
 * An agent terminal already has one; an operator-opened terminal gets it here, seeded by
 * replaying the PTY's ring — exact unless the ring has wrapped, in which case every read says
 * `approximate`. An exited terminal is seeded from its tombstone's raw tail, which is always
 * approximate. Returns `undefined` for an id the registry does not know.
 *
 * Synchronous on purpose: the ring is replayed and the model registered in one tick, so no chunk
 * of the output copy can fall between the seed and the live feed (it would be missed) or land in
 * both (it would be doubled). Output the host has not sent yet reaches the model on the live feed.
 */
export function ensureTerminalScreenModel(terminalId: string): ScreenModel | undefined {
  const existing = screenModelFor(terminalId)
  if (existing) return existing
  const trec = terminalRegistry.get(terminalId)
  if (!trec) return undefined
  const prec = trec.state === 'running' ? ptys.get(trec.ptyId) : undefined
  if (prec) {
    const model = buildScreenModel(prec, prec.applied.cols, prec.applied.rows)
    const seed = prec.ring.snapshot()
    if (seed) model.write(seed)
    if (prec.ring.wrapped) model.markApproximate()
    setScreenModel(terminalId, model)
    return model
  }
  if (trec.state === 'exited' && trec.finalSnapshot !== undefined) {
    // The size the process had, not one asked of it too late.
    const size = trec.appliedSize ?? trec.size
    const model = new ScreenModel({
      cols: size.cols,
      rows: size.rows,
      onBacklog: () => {}
    })
    model.write(trec.finalSnapshot)
    model.markApproximate()
    setScreenModel(terminalId, model)
    return model
  }
  return undefined
}

/**
 * T481: the operator turned the folder's read opt-in OFF. Frees the lazily built models of their
 * terminals there, so a closed door stops costing parse work on main's thread. Agent terminals
 * keep theirs (they never depended on the opt-in). The next permitted read rebuilds from the ring.
 */
export async function dropOperatorScreenModels(folder: string): Promise<void> {
  const target = await normalizeFolderPath(folder)
  for (const rec of terminalRegistry.list()) {
    if (rec.origin !== 'operator') continue
    if ((await normalizeFolderPath(rec.folder)) === target) dropScreenModel(rec.terminalId)
  }
}

/**
 * T474 B2: main owns an agent terminal's teardown. Kills the PTY of `terminalId` — mounted
 * in a pane or not — and tombstones the record as `closed` AT ONCE, so its `TERMINAL_LIMIT`
 * slot is free the moment this returns instead of whenever the kernel reports the exit.
 * Returns whether a live terminal was closed (false: unknown, or already exited).
 */
export function closeTerminalPty(terminalId: string): boolean {
  const rec = terminalRegistry.get(terminalId)
  if (!rec || rec.state === 'exited') return false
  terminalLeases.revoke(terminalId)
  // Read before the destroy takes the record.
  const applied = ptys.get(rec.ptyId)?.applied
  const output = ptyDeps ? destroyPty(rec.ptyId) : undefined
  terminalRegistry.markExited(rec.ptyId, null, tailSnapshot(output ?? ''), undefined, applied)
  scheduleScreenModelDrop(terminalId, TOMBSTONE_MS)
  return true
}

/**
 * T474 B5 (spec §4.4): an agent types into a terminal. ONE `pty.write` per call — the bytes of a
 * send are handed over whole, so an operator keystroke arriving through `pty:write` can never
 * land in the middle of them. It does NOT go through `pty:write`: that door stamps
 * `lastOperatorWriteAt`, and an agent's bytes are not the operator typing. Stamps
 * `lastAgentWriteAt` instead. Returns false when the PTY is gone (exited, or never existed) or the operator disconnected the
 * terminal.
 */
export function writeTerminalPty(terminalId: string, data: string): boolean {
  const trec = terminalRegistry.get(terminalId)
  // The operator's Disconnect revokes agent access at once, whatever a call judged earlier.
  if (!trec || trec.state !== 'running' || trec.disconnected) return false
  const prec = ptys.get(trec.ptyId)
  if (!prec) return false
  try {
    prec.pty.write(data)
  } catch {
    // A PTY that died between the check and the write: the exit path will tombstone it.
    return false
  }
  terminalRegistry.noteAgentWrite(terminalId)
  return true
}

let ptyDeps: CreatePtyDeps | null = null

/**
 * T474: spawn the shell PTY of an agent terminal from main (spec §4.1 step 4) — at the verb,
 * not when a pane happens to mount, because a folder nobody is viewing never mounts one.
 * Returns the internal ptyId (never exposed to agents). Throws before
 * {@link registerPtyHandlers} has run, which cannot happen once the MCP server is up.
 */
export function createTerminalPty(input: {
  terminalId: string
  folder: string
  ownerSessionId: string | null
}): Promise<string> {
  if (!ptyDeps) throw new Error('PTY handlers are not registered yet')
  // A swept tombstone's screen model has no reader left; free it before the next one is built.
  pruneScreenModels((id) => terminalRegistry.get(id) !== undefined)
  return createPty(
    {
      kind: 'shell',
      cwd: input.folder,
      cols: AGENT_TERMINAL_SIZE.cols,
      rows: AGENT_TERMINAL_SIZE.rows,
      terminal: {
        terminalId: input.terminalId,
        folder: input.folder,
        origin: 'agent',
        ownerSessionId: input.ownerSessionId
      }
    },
    ptyDeps
  )
}

/**
 * T474: undo a terminal PTY that was created but never made it to the operator (the
 * `pane.split` dispatch failed after `createPty` succeeded). Kills the process and removes
 * every trace — the registry record included, so no tombstone is left for a terminal nobody
 * ever saw. A no-op for an unknown ptyId.
 */
export function discardTerminalPty(ptyId: string): void {
  const rec = ptys.get(ptyId)
  const terminalId = terminalRegistry.getByPtyId(ptyId)?.terminalId ?? ''
  terminalLeases.revoke(terminalId)
  terminalRegistry.forget(terminalId)
  dropScreenModel(terminalId)
  if (!rec) return
  ptys.delete(ptyId)
  dropSessionScreen(ptyId)
  try {
    rec.pty.kill()
  } catch {
    // already dead
  }
  release(ptyId)
}

/**
 * Resolves once every byte the host had received from this terminal's PTY is in the ring and the
 * screen model: the output is coalesced in the host, so a reader asks before it reads. An exited
 * or unknown terminal resolves at once.
 */
export function flushTerminalPty(terminalId: string, done?: () => void): Promise<void> {
  const trec = terminalRegistry.get(terminalId)
  if (!trec || trec.state !== 'running' || !ptys.has(trec.ptyId)) {
    done?.()
    return Promise.resolve()
  }
  return new Promise((resolve) =>
    flush(trec.ptyId, () => {
      // Inside the handling of the host's answer: no later output is applied before this runs.
      done?.()
      resolve()
    })
  )
}

/**
 * What `createPty` needs from `registerPtyHandlers`' closure. Everything else it touches is
 * module-level state (`ptys`, `sessionIndex`, …), so it can be called without an IPC event.
 */
export interface CreatePtyDeps {
  getWindow: () => BrowserWindow | null
  /** Run the hibernation policy for a trigger, parking whatever it names. */
  runPolicy: (trigger: Trigger) => string[]
}

/**
 * Spawn a PTY and register it. The body of the `pty:create` IPC handler, extracted
 * unchanged (T475) so main can create PTYs without a renderer round-trip.
 */
/**
 * PR #492 review: the Claude adapter announces `session.started` once the launch argv is known,
 * before the rest of the spawn (boot args, MCP args, node-pty itself) has run. A launch that fails
 * after that announcement routes `session.ended { reason: 'failed' }` for the row, or the signal
 * monitor would flag a row with no process as "no signal" and keep it. `announcedKey` is set right
 * after the adapter call and cleared once the PTY is wired, from when `onExit` routes the end.
 */
export function createPty(opts: CreateOpts, deps: CreatePtyDeps): Promise<string> {
  const key = opts.sessionKey
  // Its first try may still be alive: a second one could race that one's late failure.
  if (key && unconfirmedKeys.has(key)) return Promise.reject(new PtyHostDownError())
  // With the host down nothing starts, and nothing is restored or announced on the way.
  if (isPtyHostDown()) {
    const error = new PtyHostDownError()
    if (key) spawnFailures?.failed(key, error.message)
    return Promise.reject(error)
  }
  if (!key) return launchPty(opts, deps)
  // A second create for a key whose first is still on its way awaits that one's result: the
  // session index only learns the key once the host has answered the spawn.
  const pending = pendingCreates.get(key)
  if (pending) return pending
  const created = launchPty(opts, deps)
  pendingCreates.set(key, created)
  const settled = (): void => {
    if (pendingCreates.get(key) === created) pendingCreates.delete(key)
  }
  created.then(settled, (err: unknown) => {
    settled()
    reportSpawnFailure(key, err)
  })
  return created
}

/** What a spawn that did not work means to whoever waits on its session key. */
export interface SpawnFailureListener {
  /** The spawn timed out and may still be alive, so nothing of it is freed yet. */
  unconfirmed(sessionKey: string): void
  /** Confirmed: nothing of it runs, or what did was lost with its host. */
  failed(sessionKey: string, message: string): void
}

let spawnFailures: SpawnFailureListener | undefined
/** Keys whose last spawn timed out and has not been heard of since. */
const unconfirmedKeys = new Set<string>()

export function onSpawnFailures(listener: SpawnFailureListener): void {
  spawnFailures = listener
}

export { isPtyHostDown, PtyHostDownError }

function reportSpawnFailure(key: string, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err)
  const confirmed = err instanceof PtyHostDownError ? err.confirmed : undefined
  if (!confirmed) {
    spawnFailures?.failed(key, message)
    return
  }
  unconfirmedKeys.add(key)
  spawnFailures?.unconfirmed(key)
  void confirmed.then(() => {
    unconfirmedKeys.delete(key)
    spawnFailures?.failed(key, message)
  })
}

/** Creates that have not settled, by session key. They are not in the live index. */
const pendingCreates = new Map<string, Promise<string>>()

async function launchPty(opts: CreateOpts, deps: CreatePtyDeps): Promise<string> {
  const launch: LaunchGuard = {
    ...(opts.sessionKey ? { key: opts.sessionKey } : {}),
    ...(opts.cwd ? { folder: opts.cwd } : {}),
    terminal: (opts.kind ?? 'shell') === 'shell' && !opts.agent,
    ...(opts.terminal ? { terminalId: opts.terminal.terminalId } : {})
  }
  preparingLaunches.add(launch)
  let started = false
  try {
    const ptyId = await createPtyUnguarded(opts, deps, launch)
    started = true
    // BUG-24: the row runs again, so the ends held back for it stay unrouted.
    if (launch.launchingHolder !== undefined) heldEnds.delete(launch.launchingHolder)
    return ptyId
  } catch (err) {
    launch.mcp?.end()
    const endsRow = failLaunch(launch)
    const row = launch.failedRow
    // T545 F5: the row was bound to a session that will not run: nothing else would let go of it.
    if (row !== undefined && endsRow && launch.announcedKey === undefined) {
      if (boundNativeId(row) !== launch.boundBefore) releaseAdapterBinding(row)
    }
    if (launch.announcedKey !== undefined && endsRow) {
      // BUG-24: a launch that resolved without an id still awaits it; this delivers what that held.
      if (launch.announcedProvider !== undefined) {
        cancelAdapterLaunch(launch.announcedProvider, launch.announcedKey)
      }
      routeAdapterEvent(launch.announcedProvider ?? DEFAULT_SESSION_PROVIDER, {
        ref: { harnuSessionId: launch.announcedKey },
        at: Date.now(),
        type: 'session.ended',
        reason: 'failed'
      })
      // T545 F3: the agent launch resolved and no process will end, so its adapter is told here.
      if (launch.announcedProvider !== undefined) {
        releaseAdapterSession(
          launch.announcedProvider,
          { harnuSessionId: launch.announcedKey },
          'stop'
        )
      }
    }
    if (row !== undefined && endsRow) {
      for (const end of heldEnds.get(row) ?? []) end()
      heldEnds.delete(row)
    }
    throw err
  } finally {
    preparingLaunches.delete(launch)
    if (launch.launchingKey !== undefined) uncount(launchingKeys, launch.launchingKey)
    if (launch.launchingHolder !== undefined) releaseHolder(launch)
    if (launch.resumingAddress !== undefined) uncount(launchingResumes, launch.resumingAddress)
    if (launch.agentRow !== undefined) {
      restoreBinding(launch.agentRow)
      reviewApprovals()
    }
    // BUG-13: a launch that never got a process no longer holds its folder, and no exit will say so.
    if (!started) announcePtyGone()
  }
}

/** The row a launch announced `session.started` for, while no PTY routes its end yet. */
interface LaunchGuard {
  announcedKey?: string
  /** The provider that announced it, when not Claude (T545 D1). */
  announcedProvider?: ProviderId
  /** The row this launch holds in `launchingKeys` until it settles, wired or failed. */
  launchingKey?: string
  /** The row it was asked for, when it names one. */
  key?: string
  /** BUG-13: the folder it was asked to start in: held while the launch is prepared. */
  folder?: string
  /** A plain shell, not a session. */
  terminal?: boolean
  terminalId?: string
  /** That row was closed, or Harnu is quitting: spawn nothing. */
  cancelled?: boolean
  /** The row an agent launch holds in `launchingHolders` until it settles (T545 F3). */
  launchingHolder?: string
  /** T545 F5: that launch's client. */
  launchingProvider?: ProviderId
  /** T545 F5: that launch's row, kept after it settles. */
  agentRow?: string
  /** T545 F5: the native id the row was bound to when the launch started. */
  boundBefore?: string
  /** BUG-24: the address this launch holds in `launchingResumes` until it settles. */
  resumingAddress?: string
  /** BUG-24: {@link failLaunch}'s answer and its row, kept for its second caller. */
  endsRow?: boolean
  failedRow?: string
  /** T545 F5: the MCP server this launch's session got. */
  mcp?: HeldMcp
  /** Why it got none. */
  noMcp?: NoVerbsWhy
}

/** Every launch not yet settled, so a close or a quit can stop one before it spawns. */
const preparingLaunches = new Set<LaunchGuard>()

/** Harnu is quitting: a launch still being prepared would spawn after the cleanup. */
function cancelPreparingLaunches(): void {
  for (const launch of preparingLaunches) launch.cancelled = true
}

/** How many launches are being prepared now; 0 once each has spawned or failed (tests). */
export function preparingLaunchCount(): number {
  return preparingLaunches.size
}

/** BUG-13: what Harnu runs, or is starting: every PTY, then every launch still being prepared. */
function runningProcesses(): RunningProcess[] {
  const out: RunningProcess[] = []
  for (const [id, rec] of ptys) {
    const terminalId = terminalRegistry.getByPtyId(id)?.terminalId
    out.push({
      kind: rec.kind === 'shell' && !rec.agent ? 'terminal' : 'session',
      id: terminalId ?? rec.sessionKey ?? rec.agent?.harnuSessionId ?? id,
      folders: [rec.stageFolder, rec.cwd].filter((f) => f !== '')
    })
  }
  for (const launch of preparingLaunches) {
    if (launch.cancelled || !launch.folder) continue
    const kind = launch.terminal ? 'terminal' : 'session'
    const name = launch.terminalId ?? launch.key
    // Wired but not settled yet: the PTY above already names it. A launch with no name of its own
    // is never taken for another one: each holds its own folder.
    if (name !== undefined && out.some((p) => p.id === name)) continue
    out.push({ kind, id: name ?? `a starting ${kind}`, folders: [launch.folder] })
  }
  return out
}
setRunningProcessSource(runningProcesses)

/**
 * PR #479 review: the rows a launch has announced (and bound) while its PTY is not in the session
 * index yet. An older process of the same row that exits in that window must not route
 * `session.ended`: the binding it would release is the new launch's. Counted, since two launches
 * of one row can overlap.
 */
const launchingKeys = new Map<string, number>()

/**
 * T545 F3: the rows (`harnuSessionId`) with an agent launch in flight, counted from before the adapter's
 * `launch`, which may already acquire a server for the row. An adapter's holder is the row, so an older
 * process of it that exits in that window must not release what the new launch holds.
 */
const launchingHolders = new Map<string, number>()

/**
 * BUG-24: the `session.ended` of an old process, held back because its row was relaunching. By the
 * row the launch holds: routed if that launch fails, dropped once one wires.
 */
const heldEnds = new Map<string, Array<() => void>>()

/** BUG-24: the addresses (`provider:nativeId`) that launches in flight are resuming, counted. */
const launchingResumes = new Map<string, number>()

/** T545 F5: the clients with an agent launch in flight, counted with `launchingHolders`. */
const launchingProviders = new Map<ProviderId, number>()

/** BUG-24: whether another live agent PTY, or a resume in flight, holds the address. */
const addressHeld = (address: string, except: PtyRec): boolean =>
  launchingResumes.has(address) || addressRuns(address, except)

/** Whether a live agent PTY runs the session at the address. */
function addressRuns(address: string, except?: PtyRec): boolean {
  for (const rec of ptys.values()) {
    const a = rec === except ? undefined : rec.agent
    if (a && a.nativeId !== null && sessionAddress(a.provider, a.nativeId) === address) return true
  }
  return false
}

/** Whether a launch in flight or a live agent PTY holds the row. */
const rowIsHeld = (row: string): boolean =>
  launchingHolders.has(row) || agentPtyIdentity(row) !== null

/**
 * BUG-24: a launch failed: let go of its hold at once, so of two launches failing together the last
 * one sees it is the last. True when nothing else holds the row (a Claude launch holds none).
 */
function failLaunch(launch: LaunchGuard): boolean {
  const row = launch.launchingHolder
  if (row !== undefined) {
    launch.failedRow = row
    if (launch.launchingProvider !== undefined) noteStraySession(launch.launchingProvider, row)
    releaseHolder(launch)
    launch.endsRow = !rowIsHeld(row)
  }
  return launch.endsRow ?? true
}

/** Let go of the row a launch holds in `launchingHolders`. */
function releaseHolder(launch: LaunchGuard): void {
  if (launch.launchingHolder !== undefined) uncount(launchingHolders, launch.launchingHolder)
  if (launch.launchingProvider !== undefined) uncount(launchingProviders, launch.launchingProvider)
  launch.launchingHolder = undefined
  launch.launchingProvider = undefined
}

const boundNativeId = (row: string): string | undefined =>
  adapterBindings().find((b) => b.harnuSessionId === row)?.nativeId

/**
 * T545 F5: a launch of the row settled, or one of its processes ended. When no launch is left in flight
 * and the row still runs, it awaits no identity, and it is bound to a session that runs: of two launches,
 * one can bind the row and then fail, or run and end first.
 */
function restoreBinding(row: string): void {
  if (launchingHolders.has(row)) return
  const live = [...ptys.values()].filter((r) => r.agent?.harnuSessionId === row)
  const last = live.at(-1)
  if (!last?.agent || live.some((r) => r.agent?.nativeId === null)) return
  const { provider, nativeId } = last.agent as { provider: ProviderId; nativeId: string }
  cancelAdapterLaunch(provider, row)
  const bound = boundNativeId(row)
  if (bound === undefined || live.some((r) => r.agent?.nativeId === bound)) return
  routeAdapterEvent(provider, {
    ref: { harnuSessionId: row, nativeId },
    at: Date.now(),
    type: 'identity.bound',
    harnuSessionId: row,
    nativeId
  })
  // A re-keyed row's binding was spent already (see `pty:rekey`).
  if (last.sessionKey !== undefined && last.sessionKey !== row) releaseAdapterBinding(row)
}

/** T545 F5: the Approval Inbox opens and keeps a client's request only for a session run from here. */
setSessionHolds({
  runs: (address) => addressRuns(address),
  resumes: (address) => launchingResumes.has(address),
  row: (row) => {
    if (launchingHolders.has(row)) return 'starting'
    const agent = agentPtyIdentity(row)
    if (!agent) return 'none'
    return agent.nativeId === null ? 'unbound' : 'bound'
  },
  starts: (provider) => launchingProviders.has(provider)
})

const count = (map: Map<string, number>, key: string): void => {
  map.set(key, (map.get(key) ?? 0) + 1)
}

function uncount(map: Map<string, number>, key: string): void {
  const n = (map.get(key) ?? 0) - 1
  if (n > 0) map.set(key, n)
  else map.delete(key)
}

function announceLaunch(launch: LaunchGuard, key: string): void {
  launch.announcedKey = key
  launch.launchingKey = key
  count(launchingKeys, key)
}

async function createPtyUnguarded(
  opts: CreateOpts,
  deps: CreatePtyDeps,
  launch: LaunchGuard
): Promise<string> {
  const { getWindow, runPolicy } = deps
  // Whose a woken session is, is known here or nowhere: a turn of the operator's (a walk, a comment) wakes
  // one of theirs the way a message does. One Harnu knows nothing of, as after a restart, is the operator's.
  // Nor can a window make one of the operator's an agent's, when an agent's terminal had it open.
  const origin = opts.sessionKey ? spawnOriginForSession(opts.sessionKey) : undefined
  if (
    opts.wakeGesture === 'peer-message' ||
    (opts.agent?.resumeNativeId && origin === 'operator')
  ) {
    opts = { ...opts, spawnedBy: origin ?? 'operator' }
  }
  // Spent here, whatever comes of this start.
  const unattended =
    opts.agent !== undefined &&
    takeAgentStart(opts.agentStart, {
      provider: opts.agent.provider,
      folder: opts.cwd ?? '',
      prompt: opts.agent.prompt
    })
  if (opts.agent && (opts.kind ?? 'shell') !== 'shell') {
    throw new Error('An agent client launch takes no Claude kind')
  }
  // BUG-43: before a shelved worktree is restored or a session is parked for it.
  if (opts.agent) assertClientRunsHere(opts.agent.provider)
  // Dedup (I1): if this logical session already has a live PTY, reuse it
  // instead of spawning a duplicate `claude --resume`. This guard lives in
  // the main process, so it survives a renderer reload — the case that
  // produced two `claude --resume <uuid>` clones (2026-06-01 spec §1, Defect 3).
  if (opts.sessionKey) {
    const existing = sessionIndex.getPtyId(opts.sessionKey)
    if (existing && ptys.has(existing)) return existing
  }
  const id = randomUUID()
  // S-12, as for Claude below: a new session of another client that a run asked for. Its row is in the
  // run set before anything here can fail, for the operator can start a failed row again much later;
  // its own id goes there before its terminal starts.
  /** T545 F7: the mission step that session of another client is started for. */
  let agentStep: StepScope | undefined
  if (opts.agent && (opts.agentControlled || opts.spawnedBy === 'agent') && !opts.readOnly) {
    const { resumeNativeId, forkFromNativeId, prompt } = opts.agent
    const claim = { agentControlled: !!opts.agentControlled, prompt }
    if (!resumeNativeId && !forkFromNativeId) {
      const spawn = takePendingSpawn(opts.cwd ?? '', Date.now(), claim)
      if (spawn) agentStep = { ...spawn, folder: opts.cwd ?? '' }
      if (takeRunSpawn(opts.cwd ?? '', Date.now(), claim)) {
        await noteRunSpawnedSession(opts.sessionKey ?? `synthetic-${id}`)
      }
    }
  }
  // U2.3a (design C3): a session or terminal starting in a shelved worktree brings it back first.
  // Every spawn funnels through here (resume, new session, terminal, MCP `spawn_terminal`), so this
  // is the one place. A failed restore must never start anything in another folder (BUG-144 shape):
  // a plain terminal rejects, a Claude session shows a notice below instead of `claude`.
  let restoreFailure: { reason: ShelvedRestoreFailure; message: string } | null = null
  if (opts.cwd) {
    const restored = await ensureShelvedRestored(opts.cwd)
    if (restored.status === 'failed') {
      if ((opts.kind ?? 'shell') === 'shell') {
        throw new ShelvedRestoreError(restored.reason, restored.message, opts.cwd)
      }
      restoreFailure = { reason: restored.reason, message: restored.message }
    }
  }
  // T119 cap: the fleet is about to grow, so park the coldest eligible session(s) to stay
  // at/under maxLive. Runs AFTER the dedup guard (a reused PTY isn't growth). Yields —
  // parks nobody and lets the spawn through — when nothing is eligible (spec §3.5).
  if (opts.sessionKey) runPolicy('cap')

  const kind: PtyKind = opts.kind ?? 'shell'

  // Resolve binary + args per kind. `claude-*` paths surface a clear error
  // when the CLI isn't on PATH so the renderer can show a useful message
  // instead of `spawn ENOENT`.
  let command: string
  let args: string[]
  // `ANTHROPIC_*` overrides from a resolved custom-endpoint provider (local
  // model fallback). Empty for the Anthropic default; merged into the spawn
  // env below. Only `claude-*` kinds carry a provider.
  let providerEnv: Record<string, string> = {}
  // T389: the companion mod's plan for THIS spawn (null → exactly as before), and the plugin
  // dirs Harnu itself put on the argv (what the sideload retry may take off again).
  let companionPlan: CompanionSpawnPlan | null = null
  let agentRoute: PtyRec['agent'] | undefined
  /** T545 D7: the client was launched with Harnu's message tool (set where the launch adds it). */
  let messageToolLaunched = false
  let injectedDirs: string[] = []
  if (kind === 'claude-new' || kind === 'claude-resume' || kind === 'claude-fork') {
    const claudePath = await resolveClaudePath()
    if (!claudePath) {
      throw new Error(
        'Could not find the `claude` CLI on PATH or in common install locations. ' +
          'Install it via `npm install -g @anthropic-ai/claude-code` (or your preferred method) and restart the app.'
      )
    }
    command = claudePath
    // App-managed base args per kind: the session-identity argv of the Claude adapter's
    // launch/resume/fork process spec (T545 C2). User "Claude Boot" options (global +
    // per-folder, resolved from `claude-boot.json` by cwd) are appended after
    // these by `resolveClaudeBootArgs`, which also strips any session-breaking
    // flags from the user's free-form escape hatch (see `claude-args.ts`).
    let base: string[]
    const claudeAdapter = adapterFor()
    const launchReq = { harnuSessionId: opts.sessionKey ?? id, cwd: opts.cwd ?? '' }
    // T344: the effective claudeSessionId for THIS spawn — normally just
    // `opts.claudeSessionId`, but the folder-default arm-at-spawn path
    // (below) may mint one when the caller didn't supply any, so the
    // `--session-id` argv and the `isArmed` check downstream both see the
    // SAME id.
    let effectiveClaudeSessionId = opts.claudeSessionId
    // Missions v4 S-25: a `create_session` for one step of a mission left a note for this spawn (the
    // folder is the key: one create_session is in flight per folder). Only an agent-controlled
    // `claude-new` takes it, once; its session id is minted HERE so the credential can carry it.
    let scopedSpawn: PendingSpawn | undefined
    /** The folder a resumed step session's credential was bound to (its first spawn's). */
    let scopedFolder: string | undefined
    /**
     * Automations P5 S-12 (R-7): a session a Make changes run started (its `create_session`, or a card
     * its manifest stamped) gets no `harnu.mcp.json`, at its first spawn and at every resume, so it
     * cannot start a third; a step card keeps its step credential (no verb of it starts a session).
     */
    let runWithheld = false
    if (kind === 'claude-new') {
      // A card a manifest drain or the board dispatches for a step is `spawnedBy: 'agent'` without being
      // `agentControlled`: it takes the note too (Missions v4 S-26), so it holds its step's verbs only.
      if ((opts.agentControlled || opts.spawnedBy === 'agent') && !opts.readOnly) {
        scopedSpawn = takePendingSpawn(opts.cwd ?? '', Date.now(), {
          agentControlled: !!opts.agentControlled,
          prompt: opts.bootOverride?.prePrompt
        })
      }
      if (scopedSpawn) {
        effectiveClaudeSessionId = effectiveClaudeSessionId ?? randomUUID()
        // BUG-296: main knows the real id from here on, whatever row the renderer later binds it to.
        if (opts.sessionKey) noteSpawnedSessionId(opts.sessionKey, effectiveClaudeSessionId)
        // BUG-6: the note above is taken once, so remember what this session is for: a resume of it
        // (a park, a usage-limit pause, an app restart) is given the same scope again.
        await rememberScopedSession(effectiveClaudeSessionId, scopedSpawn, opts.cwd ?? '')
      }
      // S-12: a spawn a run asked for left a note (`create_session` by folder, a drained card by its
      // boot prompt). Its id is minted here and in the run set before the process starts, so not even
      // its first event can trigger an automation.
      if ((opts.agentControlled || opts.spawnedBy === 'agent') && !opts.readOnly) {
        const run = takeRunSpawn(opts.cwd ?? '', Date.now(), {
          agentControlled: !!opts.agentControlled,
          prompt: opts.bootOverride?.prePrompt
        })
        if (run) {
          runWithheld = true
          effectiveClaudeSessionId = effectiveClaudeSessionId ?? randomUUID()
          if (opts.sessionKey) noteSpawnedSessionId(opts.sessionKey, effectiveClaudeSessionId)
          await noteRunSpawnedSession(effectiveClaudeSessionId)
          // T90: its writes are the run's own.
          linkRunSession(effectiveClaudeSessionId, run)
        }
      }
    } else if (kind === 'claude-resume' && opts.claudeSessionId && !opts.readOnly) {
      // BUG-6: a session Harnu started for a step comes back as a plain resume, whoever resumes it. It
      // keeps the credential of its step (minted afresh), never the full server and never none at all.
      // A fork is a new session and a read-only companion is deliberately weaker: neither takes it.
      const known = await scopedSessionFor(opts.claudeSessionId)
      scopedSpawn = known?.spawn
      scopedFolder = known?.folder
      await tickSessionsReady()
      runWithheld = isWithheldSession(opts.claudeSessionId)
    }
    if (kind === 'claude-new') {
      // A caller-minted uuid (T245) is emitted as `--session-id`; without one
      // this stays a bare `claude` and the CLI mints its own.
      if (opts.claudeSessionId && !isBareSessionUuid(opts.claudeSessionId)) {
        throw new Error(`Invalid claudeSessionId (expected a session uuid)`)
      }
      // T344 AC-2/AC-3: the per-folder "new sessions start as Orchestrator"
      // default. Mint a uuid (if the caller didn't supply one) and arm it
      // BEFORE spawn, so `isArmed` below — and the CLI's very first turn —
      // both see it as already armed. `shouldArmAtSpawn` independently
      // excludes every agent-dispatched shape (AC-3), so this can never
      // fire for MCP `create_session`, a board/manifest dispatch, or a
      // T245 read-only companion, regardless of the folder flag.
      const folderDefaultOn = await getUserProjectOrchestratorDefault(opts.cwd ?? '')
      if (
        shouldArmAtSpawn({
          kind,
          agentControlled: !!opts.agentControlled,
          readOnly: !!opts.readOnly,
          spawnedBy: opts.spawnedBy,
          folderDefaultOn
        })
      ) {
        effectiveClaudeSessionId = effectiveClaudeSessionId ?? randomUUID()
        try {
          await arm(effectiveClaudeSessionId, opts.cwd ?? '', 'default')
        } catch (err) {
          tellUnguarded(effectiveClaudeSessionId, opts.cwd ?? '', err)
        }
      }
      // T545 C4: Harnu mints every native id it launches (ADR-0028 §2, the minted path), so the
      // adapter binds this row to its session at launch: `identity.bound` replaces the guesswork
      // of the synthetic-to-real migration.
      effectiveClaudeSessionId = effectiveClaudeSessionId ?? randomUUID()
      base = (await claudeAdapter.launch({ ...launchReq, nativeId: effectiveClaudeSessionId })).spec
        .args
      announceLaunch(launch, launchReq.harnuSessionId)
    } else if (kind === 'claude-resume') {
      if (!opts.claudeSessionId) {
        throw new Error('claudeSessionId is required when kind === "claude-resume"')
      }
      if (!claudeAdapter.resume) throw new Error('The Claude adapter cannot resume a session')
      base = (await claudeAdapter.resume({ ...launchReq, nativeId: opts.claudeSessionId })).spec
        .args
      announceLaunch(launch, launchReq.harnuSessionId)
    } else {
      // kind === 'claude-fork' — spawn claude --resume <orig> --fork-session.
      // Claude loads the source session's full history-to-disk, then on first
      // event line writes to a fresh UUID. The two sessions diverge from there.
      if (!opts.claudeSessionId) {
        throw new Error('claudeSessionId is required when kind === "claude-fork"')
      }
      if (!claudeAdapter.fork) throw new Error('The Claude adapter cannot fork a session')
      // T545 C4: the copy's id is minted here too (`--session-id`), so it binds at launch.
      base = (
        await claudeAdapter.fork({
          ...launchReq,
          fromNativeId: opts.claudeSessionId,
          nativeId: randomUUID()
        })
      ).spec.args
      announceLaunch(launch, launchReq.harnuSessionId)
    }
    // Harnu self-awareness preamble (T55): prepended to the effective
    // --append-system-prompt when the feature is on (composeAppendSystemPrompt),
    // never clobbering the user's append and never touching --system-prompt.
    // Applied to every claude-* kind, agent and non-agent alike.
    const harnuPreambleBase = harnuPreambleProvider()
    // T98: this session's own contract, injected the SAME way (prepended ahead
    // of the user's append), independent of the T55 preamble toggle — arming a
    // session is an explicit per-session opt-in via "Promote to orchestrator",
    // so the contract lands even when the general self-awareness doc is off.
    const orchestratorArmed = effectiveClaudeSessionId
      ? await isArmed(effectiveClaudeSessionId)
      : false
    // T106: the per-repo auto-organize toggle-awareness line, resolved fresh at
    // every spawn (mirrors the T85 memory-language line) — coupled to the T55
    // preamble toggle since it's guidance about the same "Roadmap board"
    // capability that doc describes.
    const autoOrganizeAwareness = harnuPreambleBase
      ? autoOrganizeLine(await getUserProjectAutoOrganize(opts.cwd ?? ''))
      : ''
    // T138: resolves either the builtin registry (in-memory) or an
    // installed extension's contributes.modes doc (read fresh from disk) —
    // same "explicit opt-in, so the contract must always land" reasoning
    // as the orchestrator doc, now id-agnostic to whether the mode is
    // builtin or extension-contributed.
    const modeDoc = await resolveModeContract(opts.mode)
    const harnuPreamble = [
      harnuPreambleBase,
      orchestratorArmed ? HARNU_ORCHESTRATOR_DOC : '',
      modeDoc,
      autoOrganizeAwareness,
      scopedSpawn ? scopedSpawnLine(scopedSpawn) : ''
    ]
      .filter(Boolean)
      .join('\n\n')
    const spawnCfg = await resolveClaudeBootArgs(opts.cwd, base, opts.bootOverride, harnuPreamble)
    providerEnv = spawnCfg.env
    if (opts.readOnly) {
      // T245 read-only companion. Same shape as the agentControlled branch
      // below — re-resolve the merged config, force it into read-only shape,
      // rebuild argv from THAT, and withhold the app-managed --mcp-config —
      // but for a different reason: not an untrusted caller, a deliberately
      // weaker session. Rebuilding (rather than post-filtering `spawnCfg.args`)
      // is what makes it airtight: the argv is derived from a config that no
      // longer contains a way out.
      const baseCfg = await getResolvedConfig(opts.cwd)
      const merged = opts.bootOverride ? mergeBootConfig(baseCfg, opts.bootOverride) : baseCfg
      // T247: the orientation goes on AFTER the read-only shape is fixed, so
      // the prose describes a posture that is already true rather than one it
      // is asserting. `withReviewCorrective` touches `appendSystemPrompt` and
      // nothing else — no flag, no permission, no new spawn path.
      const readOnlyCfg = forceReadOnlyPermission(merged)
      args = buildClaudeArgs(
        base,
        opts.reviewCorrective
          ? withReviewCorrective(readOnlyCfg, sanitizeCorrective(opts.reviewCorrective))
          : readOnlyCfg,
        harnuPreamble
      )
    } else if (scopedSpawn && !opts.agentControlled) {
      // Missions v4 S-26: a card the drain or the board dispatches for a step. It is the operator's own
      // dispatch, so its boot config stands as it is, but it holds the scoped verbs of its step and not
      // the whole server: the app-managed --mcp-config is replaced by the credential of its role.
      const scopedArgs = effectiveClaudeSessionId
        ? await scopedMcpArgsProvider({
            ...scopedSpawn,
            sessionId: effectiveClaudeSessionId,
            folder: scopedFolder ?? opts.cwd ?? ''
          })
        : []
      args = orderMcpArgs(scopedArgs, spawnCfg.args)
    } else if (opts.agentControlled) {
      // MCP-spawned agent: untrusted. Re-resolve the merged boot cfg
      // (global ⊕ folder ⊕ override) and strip any permission-bypass flag the
      // user's own claude-boot.json may carry (forceDowngradePermission,
      // defense-in-depth), rebuilding argv from the downgraded cfg. WITHHOLD
      // the app-managed --mcp-config so the agent gets NO Harnu MCP server.
      const baseCfg = await getResolvedConfig(opts.cwd)
      const merged = opts.bootOverride ? mergeBootConfig(baseCfg, opts.bootOverride) : baseCfg
      // Missions v4 S-25 (BUG-253): a session started for one step of a mission is the exception to
      // the withholding. It gets a config of its OWN (the scoped credential of its role, in a 0600 file;
      // argv carries the path only) and never the full server, so there is still no recursive Conductor.
      const scopedArgs =
        scopedSpawn && effectiveClaudeSessionId
          ? await scopedMcpArgsProvider({
              ...scopedSpawn,
              sessionId: effectiveClaudeSessionId,
              folder: scopedFolder ?? opts.cwd ?? ''
            })
          : []
      args = orderMcpArgs(
        scopedArgs,
        buildClaudeArgs(base, forceDowngradePermission(merged), harnuPreamble)
      )
    } else {
      // Prepend Harnu's app-managed --mcp-config (when the MCP server is enabled)
      // BEFORE the user's resolved Boot args so a user --mcp-config can't bury it.
      // S-12: never for a session a run started, whoever spawns or resumes it.
      args = orderMcpArgs(runWithheld ? [] : mcpArgsProvider(), spawnCfg.args)
    }
    // Every argv injector runs INSIDE `withOptionArgs`, which hands them only the
    // OPTION portion and re-appends the bare `--` + positional pre-prompt tail
    // afterwards. That ordering is load-bearing, not cosmetic: `resolveClaudeBootArgs`
    // ends the argv with `-- <pre-prompt>`, and anything appended after that
    // separator is a POSITIONAL argument the CLI never parses as a flag. BUG-86
    // was exactly this — a freshly spawned session got neither `--settings` nor
    // `--plugin-dir`, while resumed sessions (no pre-prompt, so no separator)
    // worked. Add the NEXT injector inside this callback, never after it.
    companionPlan = await companionSpawnProvider({
      cwd: opts.cwd ?? '',
      kind,
      owner: { kind: 'pty', ptyId: id },
      trust: trustFor({
        readOnly: opts.readOnly,
        agentControlled: opts.agentControlled,
        spawnedBy: opts.spawnedBy
      })
    })
    args = await withOptionArgs(args, async (optionArgs) => {
      const before = [...optionArgs]
      let out = optionArgs
      // T92: inject per-session hook `--settings` so this Claude session POSTs its
      // lifecycle to the Hook Bridge (event-driven fleet state) and Harnu owns
      // notifications. Composes with any user `--settings` without clobbering it.
      // Applied to agent + non-agent spawns alike; a `null` provider is a no-op.
      // T90 (A-1): a session a run started also reports its tool calls, for the run ledger.
      const hookBlob = hookSettingsProvider(runWithheld ? { runTools: true } : undefined)
      if (hookBlob) out = injectHookSettings(out, hookBlob)
      // T217: emit `--plugin-dir <staged>` for the bundled skills this FOLDER has
      // switched on. A skill that is off is never staged, so it is absent from the
      // session's catalog by construction; an empty enabled set emits nothing.
      // T389: the companion is the FIRST `--plugin-dir`, inserted before the bundled-skills
      // one (and before a user's own), inside this callback so it stays before the `--`.
      out = applyCompanionArgv(out, companionPlan)
      // A machine that blocks sideloaded plugins gets neither Harnu flag (§7.8).
      if (!isSideloadBlocked()) out = await bundledSkillsArgsProvider(out, opts.cwd ?? '')
      injectedDirs = injectedPluginDirs(before, out)
      // A prompt value too large for one argv string (Linux MAX_ARG_STRLEN —
      // E2BIG, "Argument list too long") goes through `<flag>-file` instead.
      out = await spillOversizedPromptArgs(out, (flag, text) => spillPromptFile(id, flag, text))
      return out
    })
  } else if (opts.agent) {
    // T545 D1: the client's adapter builds the argv; its `env` is merged over the sanitized base
    // like a custom endpoint's, below.
    // T545 D2: a sidebar row opens under its own key (the client's native id), so the dedupe above, the
    // session index and `get_fleet`'s owner read it like any row; a keyless launch keeps a fresh id.
    agentRoute = {
      provider: opts.agent.provider,
      harnuSessionId: opts.sessionKey ?? `synthetic-${id}`,
      nativeId: null
    }
    // T545 F5: a conversation its terminal left is opened by itself again: what is told of it is its own.
    if (!rowIsHeld(agentRoute.harnuSessionId)) sessionIndex.forgetAlias(agentRoute.harnuSessionId)
    // BUG-24: a closed process's late end is not routed, so its binding can still be here, and a new
    // session of a returned-id client could not bind over it. A resume keeps it: if the resume fails,
    // the old end still finds that process's held call at the bound address.
    if (!opts.agent.resumeNativeId && !rowIsHeld(agentRoute.harnuSessionId)) {
      releaseAdapterBinding(agentRoute.harnuSessionId)
    }
    if (opts.agent.resumeNativeId) {
      launch.resumingAddress = sessionAddress(opts.agent.provider, opts.agent.resumeNativeId)
      count(launchingResumes, launch.resumingAddress)
      noteKnownSession(opts.agent.provider, opts.agent.resumeNativeId)
    }
    launch.agentRow = agentRoute.harnuSessionId
    launch.boundBefore = boundNativeId(agentRoute.harnuSessionId)
    launch.launchingHolder = agentRoute.harnuSessionId
    launch.launchingProvider = agentRoute.provider
    count(launchingHolders, agentRoute.harnuSessionId)
    count(launchingProviders, agentRoute.provider)
    const agentRow = agentRoute.harnuSessionId
    const readResumedStep = async (): Promise<void> => {
      if (agentStep || launch.resumingAddress === undefined) return
      // Opened again, by whoever: it is still that step's (as BUG-6 for a Claude session).
      const known = await scopedSessionFor(launch.resumingAddress)
      if (known) agentStep = { ...known.spawn, folder: known.folder }
    }
    const agentLaunch = await resolveAgentLaunch({
      provider: opts.agent.provider,
      cwd: opts.cwd ?? os.homedir(),
      harnuSessionId: agentRoute.harnuSessionId,
      ...(opts.agent.resumeNativeId ? { resumeNativeId: opts.agent.resumeNativeId } : {}),
      ...(opts.agent.forkFromNativeId ? { forkFromNativeId: opts.agent.forkFromNativeId } : {}),
      ...(opts.agent.model ? { model: opts.agent.model } : {}),
      ...(opts.agent.effort ? { effort: opts.agent.effort } : {}),
      ...(opts.agent.posture ? { posture: opts.agent.posture } : {}),
      ...(opts.agent.prompt ? { prompt: opts.agent.prompt } : {}),
      ...(opts.agent.options !== undefined ? { options: opts.agent.options } : {}),
      startedByAgent: opts.agentControlled === true || opts.spawnedBy === 'agent',
      unattended,
      endsRow: () => failLaunch(launch),
      // T545 E8, F5: read only for a client whose manifest takes instructions. One with a text of its
      // own gets that; the others are told what a Claude session is.
      instructions: async (clientDoc) => {
        if (typeof clientDoc === 'string') return harnuPreambleProvider(clientDoc)
        // T545 T122: a text for the verbs it has, which are decided here as they are for its key.
        if (clientDoc) await readResumedStep()
        const key = clientDoc && (await clientKeyFor(opts, opts.agent!, agentRow, agentStep))
        const doc = harnuPreambleProvider(key && clientDoc(guideKindOf(key)))
        const mode = await resolveModeContract(opts.mode)
        // T545 F6: the contract of an armed session, as Claude's launches have it above.
        const { provider, resumeNativeId } = opts.agent!
        const armed =
          resumeNativeId !== undefined && (await isArmed(sessionAddress(provider, resumeNativeId)))
        return [doc, armed ? HARNU_ORCHESTRATOR_DOC : '', mode].filter(Boolean).join('\n\n')
      },
      mcp: async () => {
        await readResumedStep()
        const given = await clientMcpFor(opts, opts.agent!, agentRow, agentStep)
        if (typeof given === 'string') {
          launch.noMcp = given
          return undefined
        }
        launch.mcp = given
        if (opts.agent!.resumeNativeId) {
          launch.mcp.runsAs(sessionAddress(opts.agent!.provider, opts.agent!.resumeNativeId))
        }
        const { mcp, scope } = launch.mcp
        if (scope?.role === 'recipient') return mcp
        if (scope) return { ...mcp, instructions: scopedSpawnLine(scope) }
        // It asks for draft cards, which only a session with Harnu's verbs can make.
        const board = harnuPreambleProvider()
          ? autoOrganizeLine(await getUserProjectAutoOrganize(opts.cwd ?? ''))
          : ''
        return { ...mcp, ...(board ? { instructions: board } : {}) }
      },
      // T545 D7: a session Harnu starts for an agent can read the messages sent to it, never the
      // operator's own (message_session refuses those anyway).
      ...(opts.spawnedBy === 'agent' && !opts.readOnly && recipientConfigWriter
        ? {
            messageTool: (address: string) =>
              recipientConfigWriter!({
                role: 'recipient',
                sessionId: address,
                folder: opts.cwd ?? os.homedir()
              })
          }
        : {})
    })
    messageToolLaunched = agentLaunch.messageTool
    agentRoute.nativeId = agentLaunch.nativeId
    if (agentLaunch.nativeId !== null) {
      const address = sessionAddress(agentRoute.provider, agentLaunch.nativeId)
      launch.mcp?.runsAs(address)
      if (isWithheldSession(agentRow)) await noteRunSpawnedSession(address)
      if (agentStep && !opts.agent.resumeNativeId) {
        // The step is bound to this address, whatever row the renderer keys the session by.
        noteSpawnedSessionId(agentRow, address)
        // Known only now: the client read the operator's own settings as it started. The session goes on,
        // and whoever dispatched the step is told (review of #759).
        if (!launch.mcp?.live()) {
          const why = launch.mcp?.leftOut() ? 'left-out' : launch.noMcp
          noteStepWithoutVerbs(agentRow, why ?? 'unknown')
        }
        await rememberScopedSession(address, agentStep, agentStep.folder)
      }
    }
    // The adapter announced `session.started`: a failure from here on routes the end.
    announceLaunch(launch, agentRoute.harnuSessionId)
    launch.announcedProvider = agentRoute.provider
    command = agentLaunch.spec.command
    args = agentLaunch.spec.args
    providerEnv = agentLaunch.spec.env
  } else {
    command = opts.cmd ?? defaultShell()
    args = opts.args ?? []
  }

  // Build the child env. `sanitizeSpawnEnv` strips AppImage-runtime pollution
  // (mount-rooted PATH/LD_LIBRARY_PATH/… entries + APPDIR/APPIMAGE/ARGV0/OWD)
  // so the spawned shell runs in the same environment a normal terminal would
  // — without it, the AppImage's bundled libs/PATH leak into every session and
  // break the user's tooling (e.g. mise: "<AppImage> is not a valid shim").
  // No-op outside an AppImage. Then merge `CLAUDE_CODE_NO_FLICKER=1` when the
  // per-session toggle is on (see `findings/04-pty-xterm-production.md` §4).
  const env: Record<string, string> = {
    ...sanitizeSpawnEnv(process.env as Record<string, string | undefined>, {
      execPath: process.execPath
    }),
    ...(opts.noFlicker ? { CLAUDE_CODE_NO_FLICKER: '1' } : {}),
    // Custom-endpoint provider overrides (ANTHROPIC_BASE_URL / _MODEL / auth).
    // Last so they win over any inherited Anthropic env from the parent.
    ...providerEnv
  }
  // Restore the user's real toolchain on PATH. A GUI/AppImage launch never
  // sourced `.zshrc`/`mise activate`, so `node` (mise) and `rtk` (~/.local/bin)
  // are missing — spawned `claude` sessions then fail their `command` hooks
  // with `… not found`. Fold the login-shell PATH (captured once) ahead of the
  // sanitized base. Best-effort: a failed capture leaves PATH untouched.
  const mergedPath = mergeLoginPath(env.PATH, await loginPathOnce())
  if (mergedPath) env.PATH = mergedPath
  // Stale-directory guard for claude kinds. The session UUID is registered
  // under the slug derived from its ORIGINAL cwd; if that directory was
  // deleted (worktree pruned, project moved), `claude --resume` looks in
  // a different slug and prints a confusing "No conversation found" error.
  // We catch this earlier and show a clear message instead of letting the
  // user think the app is broken.
  let runCommand = command
  let runArgs = args
  let runCwd = resolveCwd(opts.cwd)
  const wantedDirMissing =
    (kind === 'claude-resume' || kind === 'claude-new' || kind === 'claude-fork') &&
    !!opts.cwd &&
    !existsSync(opts.cwd)
  const noClaude = wantedDirMissing || restoreFailure !== null
  if (noClaude) {
    const notice = restoreFailure
      ? buildRestoreFailedNotice(opts.cwd ?? '', restoreFailure.message)
      : buildMissingDirNotice(opts.cwd ?? '')
    runCommand = notice.command
    runArgs = notice.args
    runCwd = os.homedir()
  }

  // Closed (or quitting) while this launch was being prepared: an adapter can take seconds. A
  // close after this waits for the host's answer to the spawn, below.
  if (launch.cancelled) {
    removeSpilledPromptFiles(id)
    throw new Error('The session was closed before it started')
  }

  // T389: the spawn token. It never survives from the parent env, and is minted only when
  // `claude` really runs (the missing-directory notice replaces the command, so it gets none).
  const companionOwner: SpawnOwner = { kind: 'pty', ptyId: id }
  applyCompanionEnv(env, {
    plan: companionPlan,
    owner: companionOwner,
    dirMissing: noClaude
  })
  // The retry below only ever applies to a spawn that carried the COMPANION's plugin dir.
  const companionInjected =
    !!companionPlan && !noClaude && injectedDirs.includes(companionPlan.pluginDir)
  const spawnOpts = {
    name: 'xterm-256color',
    cwd: runCwd,
    cols: opts.cols,
    rows: opts.rows,
    env
  }

  // `id` names the output stream in the host; a spawn that fails throws here as node-pty's would.
  const firstHost = hostGeneration()
  // S-5b: only main registers an agent terminal (`createTerminalPty`), so no window asked for it.
  const background = opts.terminal?.origin === 'agent'
  const pty = spawn(runCommand, runArgs, { ...spawnOpts, ptyId: id, background })
  await pty.whenSpawned
  // Closed while the host was starting it: its exit runs nothing, since it was never wired.
  if (launch.cancelled) {
    pty.kill()
    release(id)
    releaseCompanionSpawn(companionOwner, 'spawn-aborted')
    removeSpilledPromptFiles(id)
    throw new Error('The session was closed before it started')
  }

  const spawnedAt = Date.now()
  const rec: PtyRec = {
    pty,
    ring: new RingBuffer(RING_CAP_BYTES),
    seq: 0,
    given: 0,
    sessionKey: opts.sessionKey,
    kind,
    cols: opts.cols,
    rows: opts.rows,
    startedAt: spawnedAt,
    lastActivityAt: spawnedAt,
    // T215: fail closed — an unstamped spawn is treated as the operator's.
    spawnedBy: opts.spawnedBy === 'agent' ? 'agent' : 'operator',
    cwd: runCwd,
    stageFolder: opts.cwd ?? '',
    applied: { cols: opts.cols, rows: opts.rows },
    ...(agentRoute ? { agent: agentRoute } : {}),
    ...(launch.mcp ? { mcp: launch.mcp } : {}),
    ...(kind === 'claude-new' && opts.claudeSessionId
      ? { claudeSessionId: opts.claudeSessionId }
      : {})
  }
  ptys.set(id, rec)
  // T474: a terminal PTY is a plain shell the registry knows about. No `sessionKey`.
  let terminalRec: ReturnType<typeof terminalRegistry.register> | undefined
  if (opts.terminal && kind === 'shell') {
    terminalRec = terminalRegistry.register({
      terminalId: opts.terminal.terminalId,
      ptyId: id,
      folder: opts.terminal.folder,
      origin: opts.terminal.origin,
      ownerSessionId: opts.terminal.ownerSessionId ?? null,
      ...(opts.terminal.disconnected ? { disconnected: true } : {}),
      shellPid: rec.pty.pid,
      size: { cols: opts.cols, rows: opts.rows }
    })
    // T480: an agent terminal is exact from byte 0, so its screen model is born with it. An
    // operator one gets its model lazily, on the first permitted read (T481, spec §5.2).
    if (terminalRec.origin === 'agent') {
      setScreenModel(opts.terminal.terminalId, buildScreenModel(rec, opts.cols, opts.rows))
    } else {
      // The operator's pane built its xterm BEFORE asking for this PTY, so a renderer xterm
      // already answers terminal queries (spec §5.4): the model must never answer too.
      terminalRec.rendererAttached = true
    }
  }
  if (opts.sessionKey) {
    // Waking clears the parked flag, so a session with a live PTY can never stay
    // flagged as hibernated (T119, spec §5.1 — self-healing by construction).
    clearHibernated(opts.sessionKey)
    // BUG-70 §4: record the wake against the ledger instead of letting the
    // clear above erase the only trace a park happened. A no-op when this
    // key has no open park entry (the common "brand-new session" case).
    recordWake(opts.sessionKey, spawnedAt, opts.wakeGesture ?? 'unknown')
    // Seed focus so a just-spawned session is never instantly the coldest victim.
    lastFocusedAt.set(opts.sessionKey, spawnedAt)
    sessionIndex.register(opts.sessionKey, id)
    // Known live from this moment: the model finishes its row if only the head was read (C-5, AC-7).
    markSessionLive(opts.sessionKey)
    sessionSpawnOrigins.set(opts.sessionKey, rec.spawnedBy ?? 'operator')
    if (messageToolLaunched || opensMessages(launch.mcp?.scope))
      sessionMessageTool.add(opts.sessionKey)
    else sessionMessageTool.delete(opts.sessionKey)
    // Only a client whose notice is typed needs its screen read.
    if (messageToolLaunched) {
      sessionScreens.set(
        id,
        sessionScreenHost.open(id, rec.cols, rec.rows, (over) => {
          rec.modelPaused = over
          applyFlow(rec)
        })
      )
    }
    // Announce session readiness on a single channel (payload carries the
    // sessionKey) so the renderer can blanket-subscribe (`onSessionReady`)
    // and gate agent-prompt injection without knowing keys ahead of time.
    // `ptyId` rides along for the MCP fleet view (resolve without polling).
    getWindow()?.webContents.send('pty:sessionReady', { sessionKey: opts.sessionKey, ptyId: id })
    // T215: settle any main-process waiter parked on this key. The wake path
    // (`message_session` on a parked recipient) has to know the resume
    // actually landed before it resolves a socket — a live PTY is not yet a
    // bound socket, but it is the precondition for one.
    resolveSessionReadyWaiters(opts.sessionKey)
  }

  // T389: the process behind `rec.pty` can be replaced ONCE by the sideload retry (below), so
  // the data and exit handlers are attached per process rather than once per record.
  let firstTail = ''
  let blockedTimer: ReturnType<typeof setTimeout> | null = null

  /** The end of this PTY. Runs exactly once, whichever way it ends. */
  const finalizeExit = (evt: PtyExit): void => {
    rec.mcp?.end()
    releaseCompanionSpawn(companionOwner, 'pty-exit')
    // After the sideload retry above, which respawns from the same argv.
    removeSpilledPromptFiles(id)
    // BUG-70 §3.2: the fact travels WITH the event rather than suppressing it —
    // other `pty:exit` consumers (pre-prompt gate, prompt submitter, helper-pane
    // watch) still need the cancel signal on a park. `reason` absent on the wire
    // means natural (a stale preload/renderer pair keeps today's behavior).
    const reason: PtyExitReason = isParking(id) ? 'park' : 'natural'
    clearParking(id)
    // T484 F1: the shell ended, so the operator's approval to type into it ends with it.
    const endedTerminal = terminalRegistry.getByPtyId(id)?.terminalId
    if (endedTerminal) terminalLeases.revoke(endedTerminal)
    // T474: keep the record as a tombstone; `closed` iff `pty:destroy` ran first.
    // A process lost with its host did not end with a code of its own.
    const exitCode = evt.hostRestart ? undefined : evt.exitCode
    terminalRegistry.markExited(
      id,
      exitCode ?? null,
      terminalRegistry.hasPty(id) ? tailSnapshot(ptys.get(id)?.ring.snapshot() ?? '') : undefined,
      evt.hostRestart,
      ptys.get(id)?.applied
    )
    if (terminalRec) scheduleScreenModelDrop(terminalRec.terminalId, TOMBSTONE_MS)
    // Lost with its host: a `create_session` still waiting on this key will never see a transcript.
    if (evt.hostRestart && opts.sessionKey) spawnFailures?.failed(opts.sessionKey, PTY_HOST_DOWN)
    // S-5b: a document some of this output was kept from is owed the last screen. The host sends it
    // on `release`; a lost host cannot, so main sends what its own ring holds, which is as exact as
    // a replay and no more.
    const ended = ptys.get(id)
    const doc = hostLink.document()
    const catchUp = !!doc && ended?.withheldFrom === doc
    if (catchUp && ended && evt.hostRestart) {
      getWindow()?.webContents.send('pty:revealed', {
        doc,
        id,
        request: 0,
        kind: 'snapshot',
        data: ended.ring.snapshot(),
        endSeq: ended.seq,
        cols: 0,
        rows: 0
      })
    }
    getWindow()?.webContents.send('pty:exit', {
      id,
      exitCode: evt.exitCode,
      signal: evt.signal,
      reason,
      // The last offset the window was given: the page shows the exit after the output through it
      // (S-4a), and never waits for output it was not sent (S-5b).
      seq: ended?.given ?? 0,
      ...(evt.hostRestart ? { hostRestart: true } : {}),
      ...(catchUp ? { catchUp: true } : {})
    })
    const r = ptys.get(id)
    release(id)
    ptys.delete(id)
    // T24: the PTY has left the live set; tell whoever waits for that (a worktree retried once its
    // session's PTY ends). A listener never blocks or breaks an exit.
    announcePtyGone()
    dropSessionScreen(id)
    // Prune the dead session's hook state (T13/BUG-1) before dropping the index
    // entry — resolve the key while the reverse lookup still holds it.
    const exitedKey = sessionIndex.getSessionKey(id)
    if (exitedKey) {
      // Read the state BEFORE it is pruned: whether the process ended mid-turn is its only proof.
      if (ptyExitObserver) {
        try {
          ptyExitObserver({
            sessionKey: exitedKey,
            reason,
            removedFirst: r !== rec,
            taskState: getTaskState(exitedKey),
            lastCtrlCAt: rec.lastCtrlCAt,
            cwd: rec.cwd,
            now: Date.now()
          })
        } catch (err) {
          console.error('[pty] exit observer threw', err)
        }
      }
      pruneTaskState(exitedKey)
    }
    // T545 C4: the PTY host is Harnu's, so the router says the session ended and why
    // (ADR-0028 §3 `session.ended`): a parked request of it is cancelled, for one. A close or a
    // park dropped the index entry before this ran, so it left the key on the record. If the row
    // was reopened before this exit fired, a new PTY holds that key now, and its binding is not
    // this process's to release. The same holds while the reopen is still launching: it
    // announced and bound the row before its PTY reached the index.
    const reopenedPty = rec.endedKey ? sessionIndex.getPtyId(rec.endedKey) : undefined
    const reopened =
      (reopenedPty !== undefined && reopenedPty !== id && ptys.has(reopenedPty)) ||
      (rec.endedKey !== undefined && launchingKeys.has(rec.endedKey))
    const endedKey = exitedKey ?? (reopened ? undefined : rec.endedKey)
    if (rec.agent) {
      const { provider, harnuSessionId } = rec.agent
      // T545 F5: it ended before Harnu learned its id, and a shared server may still ask for it.
      if (rec.agent.nativeId === null) noteStraySession(provider, harnuSessionId)
      // T545 F3: read before `session.ended` is routed, which drops the row's binding.
      const nativeId = adapterBindings().find(
        (b) => b.provider === provider && b.harnuSessionId === harnuSessionId
      )?.nativeId
      const routeEnd = (): void => {
        routeAdapterEvent(provider, {
          ref: { harnuSessionId },
          at: Date.now(),
          type: 'session.ended',
          reason,
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(evt.signal !== undefined && evt.signal !== 0 ? { signal: String(evt.signal) } : {})
        })
      }
      // BUG-24: a row is reopened by the key it had when it closed (`reopened` above), not only by
      // `harnuSessionId`: a re-keyed session keeps its first one, which still routes to the address
      // the new process holds. A launch in flight has not reached `launchingKeys` yet either.
      const relaunching = [rec.endedKey, harnuSessionId].find(
        (k): k is string => k !== undefined && launchingHolders.has(k)
      )
      const rowHeld = rowIsHeld(harnuSessionId)
      if (!reopened && relaunching === undefined && !rowHeld) routeEnd()
      else {
        // What is the old row's alone still goes, when the new session runs under another id.
        if (!rowHeld) {
          releaseAdapterBinding(harnuSessionId)
          cancelAdapterLaunch(provider, harnuSessionId)
          forgetSessionSignal(harnuSessionId)
        }
        // The old session's event rows go too, unless someone still holds its address: after a
        // re-key the new session's bind cannot find them. A hook row is not touched.
        if (rec.agent.nativeId !== null) {
          const address = sessionAddress(provider, rec.agent.nativeId)
          if (!addressHeld(address, rec)) cancelApprovalEvents(address)
        }
        const wired =
          (reopenedPty !== undefined && reopenedPty !== id && ptys.has(reopenedPty)) ||
          agentPtyIdentity(harnuSessionId) !== null
        if (relaunching !== undefined && !wired) {
          heldEnds.set(relaunching, [...(heldEnds.get(relaunching) ?? []), routeEnd])
        }
      }
      // The adapter's holder is the row, not the session key (a rekeyed row keeps its first one), so
      // only a reopen under the same row keeps what this process held.
      if (!rowHeld) {
        releaseAdapterSession(
          provider,
          { harnuSessionId, ...(nativeId !== undefined ? { nativeId } : {}) },
          reason === 'park' ? 'park' : 'stop'
        )
      }
      restoreBinding(harnuSessionId)
      reviewApprovals()
    } else if (
      endedKey &&
      (kind === 'claude-new' || kind === 'claude-resume' || kind === 'claude-fork')
    ) {
      routeAdapterEvent(DEFAULT_SESSION_PROVIDER, {
        ref: { harnuSessionId: endedKey },
        at: Date.now(),
        type: 'session.ended',
        reason,
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(evt.signal !== undefined && evt.signal !== 0 ? { signal: String(evt.signal) } : {})
      })
    }
    sessionIndex.removeByPtyId(id)
  }

  // T389 §7.8: a spawn that carried Harnu's plugin dir and died at once without the mod ever
  // saying hello is retried ONCE without Harnu's own `--plugin-dir` flags and without the token;
  // `pty:exit` is not forwarded for the first process.
  const respawnWithoutSideload = async (first: PtyExit): Promise<void> => {
    let second: IPty | undefined
    // How this PTY ends if the retry is lost with the host that ran its first process.
    const lost: PtyExit = { exitCode: -1, livedMs: first.livedMs, hostRestart: true }
    let ending = first
    try {
      // The retry belongs to that host: its replacement is not asked to run it.
      if (hostGeneration() !== firstHost) {
        finalizeExit(lost)
        return
      }
      reportCompanionSideloadExit(companionOwner, firstTail)
      releaseCompanionSpawn(companionOwner, 'spawn-aborted')
      inject(id, '\x1b[2mHarnu: restarted without bundled plugins.\x1b[0m\r\n')
      const retryEnv = { ...env }
      delete retryEnv.HARNU_SPAWN_TOKEN
      second = spawn(runCommand, stripInjectedPluginDirs(runArgs, injectedDirs), {
        ...spawnOpts,
        env: retryEnv,
        ptyId: id
      })
      await second.whenSpawned
      // A park or a destroy may have taken the record while the spawn was unanswered.
      if (ptys.get(id) === rec && !isParking(id)) {
        const replacement = second
        rec.pty = replacement
        // A new process starts unpaused: put the reasons to hold it back on it.
        rec.held = undefined
        applyFlow(rec)
        wire(replacement, true)
        replacement.start()
        // Living past the window means the CLI ran without the flags: this machine blocks
        // sideloaded plugins. In memory for the app run; later spawns skip both flags.
        blockedTimer = setTimeout(() => {
          if (ptys.get(id) === rec && rec.pty === replacement) markSideloadBlocked(firstTail)
        }, RETRY_WINDOW_MS)
        return
      }
    } catch (err) {
      // could not respawn: forward the first process's exit, or say its host was lost
      if (err instanceof PtyHostGoneError) ending = lost
    }
    finalizeExit(ending)
    // Its exit runs nothing: it was never wired.
    second?.kill()
    release(id)
  }

  // The screen model this PTY feeds, while its terminal id is still bound to it. Output arrives
  // coalesced, so some can come in after the id was bound to another PTY.
  const ownModel = (): ScreenModel | undefined => {
    const owner = terminalRegistry.getByPtyId(id)
    return owner?.ptyId === id ? screenModelFor(owner.terminalId) : undefined
  }

  const wire = (proc: IPty, isRetry: boolean): void => {
    proc.onData((data) => {
      if (terminalRegistry.hasPty(id)) terminalRegistry.noteOutput(id, data)
      // The model sees every byte the PTY produced, in the copy the host sends.
      // Looked up per chunk because an operator terminal's model can appear mid-life (T481).
      if (terminalRec) ownModel()?.write(data)
      sessionScreens.get(id)?.write(data)
      if (!isRetry && companionInjected) firstTail = (firstTail + data).slice(-2048)
    })

    proc.onResized((cols, rows) => {
      rec.applied = { cols, rows }
      ownModel()?.resize(cols, rows)
      sessionScreens.get(id)?.resize(cols, rows)
    })

    proc.onExit((evt) => {
      if (blockedTimer) clearTimeout(blockedTimer)
      // Never for a spawn that was not injected, a park, a destroy or a lost host.
      if (
        !evt.hostRestart &&
        !isRetry &&
        companionInjected &&
        ptys.get(id) === rec &&
        !isParking(id) &&
        shouldRetryWithoutSideload({
          injected: true,
          exitCode: evt.exitCode,
          livedMs: evt.livedMs,
          helloSeen: companionHelloSeen(companionOwner),
          retried: false
        })
      ) {
        void respawnWithoutSideload(evt)
        return
      }
      finalizeExit(evt)
    })
  }
  wire(pty, false)
  // From here `onExit` routes the session's end.
  launch.announcedKey = undefined
  // What it has said so far arrives now, its exit included. The window may hear it before the
  // create is answered; the preload keeps it for the pane (F-293).
  pty.start()

  return id
}
