/**
 * T291 — Scheduler Workers: the pure core.
 *
 * A worker is a definition; this module answers WHAT argv a tick gets (see
 * `tickArgv`) and what a finished run says. WHO is due is `automations/engine-core.ts`.
 * Framework-free and side-effect-free (no electron,
 * no node:fs) so it is exhaustively unit-tested per ADR-0001; the env-bound
 * driver lives in `scheduler-shell.ts`. The imports are
 * `hook-settings-blob.ts` and `mcp/config-file.ts` (the server-name constants),
 * both pure for the same reason.
 */

import { injectHookSettings } from './hook-settings-blob'
import { headlessArgv, headlessFlag } from './claude-headless'
import { MCP_TOOLS } from './mcp/tool-catalog'
import { ALLOWED_TOOLS_RULES, MCP_SERVER_NAMES, mcpToolName } from './mcp/config-file'
import type { WorkerPause } from './scheduler-failure-core'
import type {
  CapabilityManifest,
  ModelCheck,
  NeutralTool,
  ProviderId,
  TickPlan
} from '../shared/agent-adapter'
import { capabilityGates } from '../shared/capability-gates'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'

export { FAILURE_STREAK_LIMIT } from './scheduler-failure-core'
export type { WorkerPause, PauseReason } from './scheduler-failure-core'

/** How much a tick is allowed to do. See the spec §4.4/§4.5. */
export type WorkerMode = 'observe' | 'act' | 'steward'

/** Why a (retired) steward was woken; the mission observer still names one when it asks. */
export type WakeReason = 'ledger' | 'ci' | 'child-idle' | 'blocker-cleared' | 'fallback'

/** Terminal state of one tick. `stopped` is an operator action, not a failure. */
export type RunStatus = 'ok' | 'error' | 'timeout' | 'skipped' | 'stopped'

/**
 * T304 — how much of its own machinery a worker reports (spec §5.3 extended).
 *
 * `silent` is not "no notifications": the two terminal cases the scheduler has
 * always owned — a worker paused by its failures or a sign-in, a worker whose folder
 * vanished — fire in every state. What the three states select is what happens
 * PER TICK, and the default is deliberately nothing: a 5-minute worker fires
 * 288 times a day, and a notification per tick is a notification nobody reads.
 *
 * The division of labour this encodes: **the prompt owns "tell me when
 * something is interesting"** (`mcp__harnu__notify` is allowlisted for
 * `observe` and unrestricted for `act`, so a worker already speaks for itself),
 * **the scheduler owns "tell me the machinery broke"**. Turning this up is how
 * you hear the machinery; leaving it `silent` is how you avoid hearing the same
 * finding twice.
 */
export type NotifyOn = 'silent' | 'failure' | 'found' | 'every'

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface Worker {
  id: string
  name: string
  enabled: boolean
  /** Free text. Names skills inline; there is no attach-skills field by design. */
  prompt: string
  /** REQUIRED — the tick's cwd and the source of its staged skills. */
  folder: string
  everyMinutes: number
  runOnBoot: boolean
  model: string
  effort: Effort
  mode: WorkerMode
  timeoutSeconds: number
  /** Prepend the previous run's result as one line. */
  carryLastResult: boolean
  /**
   * How loudly this worker reports its own ticks. Optional so a worker
   * persisted before T304 resolves to `silent` — see `resolveNotifyOn`.
   */
  notifyOn?: NotifyOn
  /** Retired (BUG-164): kept so saved workers load; `observe` has no shell, so it grants nothing. */
  extraReadCommands?: string[]
  /**
   * BUG-166: `observe` only. Opt-in to `WebFetch`. Off unless this is the literal `true`: a tick that
   * can `Read` any file the operator can read and also reach the internet can send what it read
   * anywhere (a URL query is enough), and a prompt injection in anything it reads is enough to
   * make it try. Optional so a worker persisted before the field existed type-checks; the store
   * resolves it to `false` on load.
   */
  allowNetwork?: boolean
  /** Advanced: replaces the default system prompt. */
  systemPrompt?: string
  /**
   * Retired (Missions v4 S-38): `'steward'` marks a worker an older Harnu created for a mission. It
   * is kept so such a store still loads and boot can retire it; nothing creates or runs one. Absent
   * = a user worker.
   */
  category?: 'steward'
  /** The mission a retired steward was bound to; set only with `category: 'steward'`. */
  missionId?: string
  /** Consecutive real failures (`scheduler-failure-core.ts`). Three pause the worker. */
  failureStreak: number
  /**
   * Automations P1: present while Harnu holds the worker back (a sign-in, three real failures, a
   * transient back-off). It never touches `enabled`, which stays the operator's switch. Optional
   * and additive, so a file written before it loads, and an older Harnu ignores it.
   */
  paused?: WorkerPause
  /**
   * T483: epoch-ms the operator pinned this worker; present = pinned, and the value orders the
   * Pinned group. Pure curation — it never changes whether, when or how the worker runs. Only the
   * operator sets it (`scheduler:setPinned`); `update_worker` can neither set nor clear it.
   */
  pinnedAt?: number
  /**
   * T545 D6: the client the tick runs on. Absent = the default client (Claude Code), and the store
   * writes it only for another client, so a store of Claude workers is never migrated or rewritten.
   * Read it through {@link workerProvider}.
   */
  provider?: ProviderId
}

/** T545 D6: the client `w` runs on. A worker stored without one runs on the default client. */
export function workerProvider(w: Pick<Worker, 'provider'>): ProviderId {
  return w.provider ?? DEFAULT_SESSION_PROVIDER
}

/** T483: pin `w` at `now`. Already pinned keeps its original time, so the order never jumps. */
export function pinWorker<W extends { pinnedAt?: number }>(w: W, now: number): W {
  return typeof w.pinnedAt === 'number' ? w : { ...w, pinnedAt: now }
}

/** T483: unpin `w` — the key is removed, not set to `undefined`, so it never reaches the file. */
export function unpinWorker<W extends { pinnedAt?: number }>(w: W): W {
  if (!('pinnedAt' in w)) return w
  const rest = { ...w }
  delete rest.pinnedAt
  return rest
}

export interface Run {
  workerId: string
  startedAt: number
  endedAt: number
  durationMs: number
  status: RunStatus
  result: string
  terminalReason: string
  numTurns: number
  costUsd: number
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number }
  denials: string[]
}

/**
 * A brand-new worker, as the form first shows it.
 *
 * It is deliberately born DISARMED. Creating a worker and arming one are two
 * different acts, and conflating them meant a worker created at 14:00:01 was
 * already due at 14:00:30 with whatever half of the form had been typed by
 * then. `enabled` is the operator's switch, not a side effect of clicking New.
 */
export function newWorker(id: string): Worker {
  return {
    id,
    name: '',
    enabled: false,
    prompt: '',
    folder: '',
    everyMinutes: 30,
    runOnBoot: false,
    model: 'haiku',
    effort: 'low',
    mode: 'observe',
    timeoutSeconds: 300,
    carryLastResult: false,
    notifyOn: 'silent',
    allowNetwork: false,
    failureStreak: 0
  }
}

/** Each tick is a full `claude` process; two at once is the machine's budget. */
export const MAX_CONCURRENT_TICKS = 2

// ── run notifications (T304) ────────────────────────────────────────────────

/**
 * The state a worker resolves to. Absent means `silent`, which is what makes
 * T304 additive: every worker persisted before it — and every one whose
 * `schedulers.json` still predates the field — keeps behaving exactly as it did.
 */
export const NOTIFY_ON_VALUES: readonly NotifyOn[] = ['silent', 'failure', 'found', 'every']

export function resolveNotifyOn(worker: Pick<Worker, 'notifyOn'>): NotifyOn {
  // A value read off disk is whatever the file said, not necessarily one of the
  // three — a hand-edited or half-written `schedulers.json` must resolve to the
  // quiet state, never to an unknown one that then falls through to `every`.
  const raw = worker.notifyOn as string | undefined
  return NOTIFY_ON_VALUES.includes(raw as NotifyOn) ? (raw as NotifyOn) : 'silent'
}

/**
 * Whether ONE finished tick should raise a notification of the scheduler's own.
 *
 * Two statuses are inert in every state, for the same reason `nextFailureStep`
 * treats them as inert:
 *
 * - `stopped` — the operator pressed Stop. Notifying someone about the thing
 *   they just did themselves is noise, and it is not a failure.
 * - `skipped` — the tick never ran (a condition did not hold, or one was
 *   already waiting for a slot). There is no run to report on.
 *
 * `every` is a superset of `failure`, not an alternative to it: the operator
 * who asked to hear about every run did not ask to stop hearing about the
 * failed ones. Automations P4: so is `found` (PRD §5.1 ladder), which adds the
 * runs that did or found something (`useful`, read off the run's `result:` line).
 */
export function shouldNotifyRun(
  worker: Pick<Worker, 'notifyOn'>,
  status: RunStatus,
  useful?: boolean
): boolean {
  const mode = resolveNotifyOn(worker)
  if (mode === 'silent') return false
  if (status === 'stopped' || status === 'skipped') return false
  const failed = status === 'error' || status === 'timeout'
  if (mode === 'failure') return failed
  if (mode === 'found') return failed || (status === 'ok' && useful === true)
  return true
}

// ── useful runs (Automations P4, PRD §5.1) ──────────────────────────────────

/** What one run counts as, in the day counts and on the screen. */
export type RunKind = 'useful' | 'nothing' | 'failed' | 'skipped' | 'unknown'

/**
 * What a run counts as. A run that was not asked for the `result:` line (one from before the
 * update) is `unknown`: neither useful nor nothing, so old history never inflates the bars. A
 * skipped or stopped run never reported anything, so it is never useful.
 */
export function runKind(run: { status: RunStatus; asked?: boolean; useful?: boolean }): RunKind {
  if (run.status === 'skipped' || run.status === 'stopped') return 'skipped'
  if (run.status !== 'ok') return 'failed'
  if (run.asked !== true) return 'unknown'
  return run.useful === true ? 'useful' : 'nothing'
}

const RESULT_LINE = /^[ \t]*result:[ \t]*(.*?)[ \t]*$/i

/**
 * Split a run's raw result into the text it stores and the last `result:` line, if any. The line
 * is removed wherever it is, and the text around it trimmed; `summary` is what follows `result:`.
 */
export function splitResultLine(text: string): { text: string; summary?: string } {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = RESULT_LINE.exec(lines[i])
    if (!m) continue
    const rest = [...lines.slice(0, i), ...lines.slice(i + 1)].join('\n').trim()
    return { text: rest, summary: m[1] }
  }
  return { text }
}

/**
 * Whether an asked run was useful. `result: nothing` is not; `result: <sentence>` is. With no
 * line, D-3 (a): useful when it ended `ok` with a non-empty result, so nothing is hidden.
 */
export function usefulOf(status: RunStatus, text: string, summary: string | undefined): boolean {
  if (status !== 'ok') return false
  if (summary === undefined) return text.trim().length > 0
  return summary.length > 0 && summary.toLowerCase() !== 'nothing'
}

/**
 * Cap for any text stored on a `Run`.
 *
 * The error path always had it (`stdout.slice(0, 4000)`); the success path did
 * not, and `result` comes straight off the model — a chatty worker writes an
 * unbounded string into an append-only file, 200 records deep, every cadence.
 * One limit, both paths (T303).
 */
export const RUN_RESULT_LIMIT = 4000

/** Every stored `Run.result` goes through this, whatever produced it. */
export function capResult(text: string): string {
  return text.length > RUN_RESULT_LIMIT ? text.slice(0, RUN_RESULT_LIMIT) : text
}

/**
 * The one-line body of a per-run notification. Pure so the wording is a test
 * rather than a string buried in the spawn path.
 *
 * A failed tick leads with WHY (`terminalReason` when the process gave one,
 * the status otherwise) — that is the whole reason the operator turned this on.
 * A successful tick leads with what the worker said, because a "ran fine" with
 * no content is exactly the notification that trains people to ignore them.
 */
export function runNotificationText(run: Run): string {
  const detail = run.result.trim().replace(/\s+/g, ' ')
  if (run.status === 'ok') {
    return detail.length > 0 ? capNotification(detail) : 'Finished with no result.'
  }
  const reason = run.terminalReason.trim() || run.status
  return detail.length > 0
    ? capNotification(`${run.status} (${reason}) — ${detail}`)
    : `${run.status} (${reason})`
}

/** A notification body is a glance, not a transcript. */
const NOTIFICATION_LIMIT = 240

function capNotification(text: string): string {
  return text.length > NOTIFICATION_LIMIT ? `${text.slice(0, NOTIFICATION_LIMIT - 1)}…` : text
}

// ── tickArgv — the permission contract as argv ──────────────────────────────

/**
 * Native tools an `observe` tick may use. Read-only by construction.
 *
 * There is NO `Bash(...)` rule here, deliberately (BUG-164). A prefix rule such as
 * `Bash(git log:*)` authorizes the command followed by ANY arguments, and cannot
 * express "no `--output` anywhere": git's `--output=<path>` writes an arbitrary file,
 * so a commit message written over `.git/config` sets `core.fsmonitor` and the next
 * `git status` runs it. Flag-by-flag filtering is a losing game, so an observe tick
 * gets no shell and reads git/PR facts through Harnu's read verbs instead
 * (`list_worktrees`, `mission_get`, `get_fleet`). Never re-add `Bash` here.
 *
 * This list is passed twice, and the two flags do different jobs. `--tools` decides which
 * built-in tools the CLI LOADS at all; `--allowedTools` only auto-approves a call to one
 * that is loaded. Without `--tools` the CLI also loads `Monitor` (a shell by another name),
 * `EnterWorktree` (runs `git worktree add`, which fires `post-checkout` hooks), the
 * Cron tools, Workflow, RemoteTrigger, `SendMessage` and `ToolSearch`, none of which a
 * `Bash` deny touches (verified against claude 2.1.294). MCP verbs are not built-ins:
 * `--tools` leaves them alone and they stay gated by the allow list below.
 *
 * `Skill` is here because a worker prompt may say "use the X skill" in prose; the
 * `/skill` slash form works without it. A skill is text, not a capability, and whatever
 * it asks for still has to pass the list above.
 *
 * `WebFetch` is NOT here: it is opt-in per worker, see {@link OBSERVE_NETWORK_TOOLS}.
 */
export const OBSERVE_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob', 'Skill']

/**
 * The one network tool, added to an `observe` tick only when the worker has `allowNetwork: true`
 * (BUG-166). `Read` is unrestricted, so a tick that can also `WebFetch` can exfiltrate any file the
 * operator can read: a URL query carries it. Opt-in, per worker, with a warning in the UI and a
 * confirm on the agent verbs.
 */
export const OBSERVE_NETWORK_TOOLS: readonly string[] = ['WebFetch']

/**
 * Native tools an `observe` tick is explicitly denied. Redundant with `--tools` on purpose:
 * a deny rule beats any allow rule, so if the CLI ever loads one of these anyway, or a rule
 * reaches the allowlist by another route, the call is still refused. Bare `Bash` matters
 * most; `Monitor` and `EnterWorktree` are the two that were found loaded and callable.
 */
export const OBSERVE_TOOLS_DENY: readonly string[] = [
  'Edit',
  'Write',
  'NotebookEdit',
  'Task',
  'Agent',
  'Bash',
  'Monitor',
  'EnterWorktree',
  'ExitWorktree',
  'CronCreate',
  'CronDelete',
  'Workflow',
  'RemoteTrigger',
  'PushNotification',
  'SendMessage',
  'ToolSearch'
]

/**
 * Verb names (no prefix) an `observe` tick may call.
 *
 * Harnu's own spawn path passes a server-level `--allowedTools mcp__harnu` (T93)
 * so no verb prompts on first call. For a tick that would be a hole, not a
 * convenience: `create_session` and `submit_manifest` would let a "read-only"
 * worker spawn an unrestricted agent, and the native allowlist does not cover
 * the MCP surface at all.
 */
const OBSERVE_ALLOW_VERBS: readonly string[] = [
  'memory_read',
  'memory_query',
  'get_fleet',
  'get_session',
  'list_worktrees',
  // T328: read-only, so an observe worker can watch for zombie containers.
  // Its stop/start/remove siblings (T329) belong on the deny list below.
  'list_containers',
  // T445: read-only, so a delivery-watchdog can report how many items are ready to clean. Its sibling
  // `release_worktree` writes a mark and belongs on the deny list below.
  'list_cleanup',
  // T614 (T611 U3): the GitHub budget snapshot, read from Harnu's in-memory tracker (no `gh` call), so a
  // watcher can slow its own polling.
  'github_budget',
  // T369 (Mission progress S8): the two Mission READ verbs, so an observe-mode
  // `delivery-watchdog` can read a mission's stored state and its derived
  // `stale` flag. Every mission WRITE verb is on the deny list below.
  'mission_get',
  'mission_list',
  // T481 (agent terminals B4, D5): the two terminal READ verbs. What a tick gets is scrubbed, and
  // an operator-opened terminal still needs its folder's opt-in. `spawn_terminal` and
  // `send_terminal` stay on the derived deny list below.
  'list_terminals',
  'read_terminal',
  // T570 (T564 U3): the browser pane READ verbs. `browser_network` can write (it turns capture on) and stays
  // on the derived deny list with every other browser verb.
  'browser_list',
  'browser_snapshot',
  'browser_screenshot',
  // Canvas map S-4: draws a saved board off screen and answers its picture; it writes nothing.
  'view_canvas',
  'browser_console',
  'browser_wait_for',
  // T569 U2: the two live-panel verbs. They are `page`-class only for EVERY caller (they refuse NOT_A_PAGE_PANE
  // on a dev server or an external site), and a page pane is offline unless the operator allowed the network, so
  // a read-only tick can keep a panel fresh with no way into anything else. Every other browser verb stays on
  // the derived deny list below.
  'browser_set_data',
  'browser_patch',
  'create_card',
  'update_card',
  'notify'
]

/**
 * Every verb the Harnu control server exposes, by name: the tool catalog, which is also what the
 * server registers. The deny list below is derived from it so it cannot fall behind.
 */
const CATALOG_VERBS: readonly string[] = MCP_TOOLS.map((t) => t.name)

/** `mcp__<server>__<verb>` for every verb under EVERY server name (current, then legacy). */
function underAllServerNames(verbs: readonly string[]): readonly string[] {
  return MCP_SERVER_NAMES.flatMap((server) => verbs.map((verb) => mcpToolName(verb, server)))
}

/**
 * Harnu verbs an `observe` tick may call, BY NAME, under BOTH the `mcp__harnu__`
 * prefix and the pre-rename `mcp__capy__` one. A tick only ever registers the
 * current server, so the legacy names are inert there — they are listed so the
 * lists cannot drift out of step if a legacy-named server ever reappears.
 */
export const OBSERVE_MCP_ALLOW: readonly string[] = underAllServerNames(OBSERVE_ALLOW_VERBS)

/**
 * Verbs an `observe` tick must never reach, under BOTH prefixes: every verb in the tool catalog
 * that is not in {@link OBSERVE_ALLOW_VERBS}. Derived, never hand-curated (BUG-166 delta 1): a
 * hand list missed `update_worker`, `delete_worker`, `plan_mission`, `get_approval`, `open_file`,
 * `speak` and `archive_card`, and a verb added tomorrow would have been missed too. A new verb is
 * denied in observe until someone allows it by name. A security boundary: a verb missing under
 * either prefix would be a leak.
 */
export const OBSERVE_MCP_DENY: readonly string[] = underAllServerNames(
  CATALOG_VERBS.filter((verb) => !OBSERVE_ALLOW_VERBS.includes(verb))
)

/**
 * Automations P5 S-12 (R-7): what a _Make changes_ run may not use. The native `SendMessage` names no
 * run, so a message it sent could not be told from the operator's, and the turn it caused would trigger
 * session automations; a run reaches another session through `message_session` on its own credential.
 */
export const ACT_TOOLS_DENY: readonly string[] = ['SendMessage']

export interface TickContext {
  /**
   * T389: the staged companion mod directory, when the mod is on for this tick. Emitted BEFORE
   * the skills `--plugin-dir` so the companion is always the first plugin dir.
   */
  companionPluginDir?: string
  /** The folder's staged bundled-skills dir, when it has any enabled. */
  pluginDir?: string
  /** Harnu's own `--mcp-config` document, when the control server is up. */
  mcpConfigPath?: string
  /** Previous run's result, used only when `carryLastResult`. */
  lastResult?: string
  /**
   * Harnu's inline hook-settings blob (`hook-bridge.ts#hookSettingsBlobJson`),
   * when the Hook Bridge is up and per-session injection is not opted out.
   *
   * Passed IN rather than read here on purpose: `tickArgv` is pure (see its own
   * doc comment), and calling the provider from inside it would make the argv a
   * function of live process state instead of its arguments — every permission
   * assertion in `tests/scheduler-argv.test.ts` would then need a running
   * bridge. The shell (`scheduler-shell.ts#startTick`) fills this the same way
   * the PTY path does.
   */
  hookSettingsJson?: string
  /**
   * Automations P4: ask the run to end with a `result:` line ({@link RESULT_INSTRUCTION}), appended
   * to the system prompt. Only the automation engine passes it; Cleanup's advisor does not.
   */
  askResult?: boolean
  /**
   * Automations P5 S-2 (R-7): the session id the run is born with (`--session-id`), minted by the
   * shell and noted as a tick session before the spawn, so the session source drops this run's
   * events whether or not the companion is on. The tick never resumes or continues, so nothing
   * else on the line competes with it.
   */
  sessionId?: string
  /**
   * Automations P5 S-4 (R-6): the event run's `Trigger:` line, put before the prompt. Built only from
   * enum values and ids (`events-core.ts`); anything that is not one line starting `Trigger: ` is
   * dropped here too.
   */
  triggerLine?: string
}

/** The one shape a trigger line may have: one line, `Trigger: ` first (R-6). */
const TRIGGER_LINE_RE = /^Trigger: [^\r\n\u2028\u2029]{1,300}$/

/**
 * Automations P4 (PRD §5.1): the line every automation run is asked to end with. Appended with
 * `--append-system-prompt`, so Claude Code's default prompt stays, and an automation's own
 * `systemPrompt` still applies before it. `runFromResult` reads the line and removes it.
 */
export const RESULT_INSTRUCTION =
  'When you are done, end your reply with one last line on its own: `result: nothing` when you ' +
  'found nothing new and did nothing, or `result: <one sentence>` saying what you found or did.'

// ── extraReadCommands — retired (BUG-164) ───────────────────────────────────
//
// `extraReadCommands` used to let an operator add `Bash(...)` rules to an `observe`
// allowlist, guarded by a verb allowlist and a writing-flag filter (BUG-108). That
// guard was the wrong shape of defense: `observe` now has no shell at all (see
// {@link OBSERVE_TOOLS}), so no rule can widen it. The field stays on the `Worker`
// record so a saved worker still loads and the MCP/UI surfaces keep their types, but
// it grants nothing, and every entry is reported as refused.

/**
 * Split configured extra read commands into the ones that widen the allowlist
 * (always none: `observe` has no shell) and the ones that were refused. `rejected`
 * exists so the shell can put the refusal in front of the operator instead of
 * dropping it in silence (see `scheduler-shell.ts#completeTick`).
 */
export function partitionExtraReadCommands(rules: readonly string[] | undefined): {
  accepted: string[]
  rejected: string[]
} {
  return { accepted: [], rejected: [...(rules ?? [])] }
}

// ── which client may run a worker (T545 D6) ─────────────────────────────────

/**
 * Why an automation cannot run on its client. One list for `create_automation`, `update_automation`,
 * the deprecated worker verbs and the Automations dialog's save.
 */
export type WorkerClientRefusalCode =
  | 'UNKNOWN_PROVIDER'
  | 'CLIENT_UNSUPPORTED_HERE'
  | 'CLIENT_DISABLED'
  | 'HEADLESS_NOT_SUPPORTED'
  | 'OBSERVE_NOT_SUPPORTED'
  | 'CLIENT_UNCHECKED'
  | 'ACT_NOT_SUPPORTED'
  | 'MODEL_REQUIRED'
  | 'MODEL_NOT_RECOGNIZED'
  | 'SYSTEM_PROMPT_NOT_SUPPORTED'
  /** Another edit kept moving the automation to another client while this one was being saved. */
  | 'CLIENT_CHANGED'

/** What the rule needs to know about the worker's client. `null`: Harnu ships no such client. */
export interface ClientForWorker {
  /** What the operator calls it ("Copilot CLI"); the provider id when absent. */
  displayName?: string
  /** The flag turned it on (always true for the default client). */
  enabled: boolean
  /** BUG-43: why it does not run on this system, when it does not. */
  unsupportedHere?: string
  manifest: CapabilityManifest
  validateModel?: (model: string) => ModelCheck
}

/** What the call that produced the worker changed. A create judges everything. */
export interface WorkerChange {
  isCreate: boolean
  /** The call named a model (an omitted one takes the form default on create). */
  modelSet: boolean
  providerSet?: boolean
  modeSet?: boolean
  systemPromptSet?: boolean
}

/**
 * Whether `w` (the worker as the call would leave it) may run on its client, and why not. Pure and
 * asked only at create and update (spec §5.9): a stored worker is never refused after the fact, and an
 * edit that leaves the client, mode, model and system prompt alone is never refused, so a worker
 * whose client was turned off can still be paused or renamed. Every capability is read through
 * `capabilityGates()`; the model is the adapter's to judge, never remapped.
 */
export function workerClientRefusal(
  w: Pick<Worker, 'provider' | 'mode' | 'model' | 'systemPrompt'>,
  client: ClientForWorker | null,
  change: WorkerChange
): { code: WorkerClientRefusalCode; message: string } | null {
  const touchesClient =
    change.isCreate ||
    change.modelSet ||
    change.providerSet === true ||
    change.modeSet === true ||
    change.systemPromptSet === true
  if (!touchesClient) return null
  const provider = workerProvider(w)
  if (!client) {
    return {
      code: 'UNKNOWN_PROVIDER',
      message: `Harnu has no client "${provider}". Leave provider out to run on the default client.`
    }
  }
  const name = client.displayName ?? client.manifest.provider
  if (client.unsupportedHere) {
    return {
      code: 'CLIENT_UNSUPPORTED_HERE',
      message: `${client.unsupportedHere}. Leave provider out to run on the default client.`
    }
  }
  if (!client.enabled) {
    return {
      code: 'CLIENT_DISABLED',
      message: `${name} is off. The operator turns it on in Settings → Clients, and it applies after a restart.`
    }
  }
  const gates = capabilityGates(client.manifest)
  if (!client.manifest.headless) {
    return {
      code: 'HEADLESS_NOT_SUPPORTED',
      message: `${name} cannot run an automation: Harnu has no headless run for it.`
    }
  }
  // A client that restricts tools another way (a sandbox) has no allowlist a check could find exact, so
  // neither installing it nor the other mode would help.
  const checkable = client.manifest.toolRestriction === 'allowlist'
  if (w.mode === 'act') {
    if (!gates.actWorker.on) {
      return {
        code: 'ACT_NOT_SUPPORTED',
        message: checkable
          ? `act automations run on the default client only. Use mode: 'observe' on ${name}.`
          : `act automations run on the default client only, and ${name} has no exact tool allowlist for a read-only (observe) one. Leave provider out to run on the default client.`
      }
    }
  } else if (client.manifest.unchecked && checkable) {
    // A read-only tick is safe only under an allowlist Harnu checked against the installed CLI.
    return {
      code: 'CLIENT_UNCHECKED',
      message:
        client.manifest.unchecked === 'not-installed'
          ? `${name} is not installed, so Harnu could not check it for a read-only (observe) automation. Install it, then try again.`
          : `Harnu could not check the installed ${name}, so it cannot tell that its tool allowlist is exact for a read-only (observe) automation. Make sure \`${client.manifest.provider} --help\` runs in a terminal, then try again.`
    }
  } else if (!gates.observeWorker.on) {
    return {
      code: 'OBSERVE_NOT_SUPPORTED',
      message: checkable
        ? `${name} has no exact tool allowlist, so it cannot run a read-only (observe) automation.`
        : `${name} has no exact tool allowlist, so it cannot run a read-only (observe) automation. Leave provider out to run on the default client.`
    }
  }
  if (w.systemPrompt && client.manifest.instructionInjection === 'none') {
    return {
      code: 'SYSTEM_PROMPT_NOT_SUPPORTED',
      message: `${name} takes no system prompt. Put the instructions in the prompt instead.`
    }
  }
  // The form default (`haiku`) is the default client's alias: carrying it to another client would be
  // the silent remap the spec forbids. The same holds the other way: a worker moving back to the
  // default client would keep a name such as `auto` and run `claude --model auto`.
  const onDefaultClient = provider === DEFAULT_SESSION_PROVIDER
  const needsOwnModel = change.providerSet === true || (change.isCreate && !onDefaultClient)
  if (needsOwnModel && !change.modelSet) {
    return {
      code: 'MODEL_REQUIRED',
      message: `An automation on ${name} needs a model of its own: pass model, for example ${onDefaultClient ? 'haiku' : 'auto'}.`
    }
  }
  if (change.modelSet || change.isCreate || change.providerSet === true) {
    const check = client.validateModel?.(w.model) ?? { ok: true as const }
    if (!check.ok) return { code: 'MODEL_NOT_RECOGNIZED', message: check.reason }
  }
  return null
}

/** T545 D6: the observe built-ins, neutrally named. {@link OBSERVE_TOOLS} is their Claude spelling. */
export const OBSERVE_TICK_TOOLS: readonly NeutralTool[] = ['read', 'grep', 'glob', 'skill']

/** T545 D6: the one network tool, neutrally named; {@link OBSERVE_NETWORK_TOOLS} in Claude's names. */
export const OBSERVE_TICK_NETWORK_TOOLS: readonly NeutralTool[] = ['web-fetch']

/** T545 D6: the Harnu verbs an observe tick may call, bare, for every client. */
export const OBSERVE_TICK_VERBS: readonly string[] = OBSERVE_ALLOW_VERBS

/** How Claude Code names each neutral tool. */
const CLAUDE_TOOL_NAMES: Record<NeutralTool, string> = {
  read: 'Read',
  grep: 'Grep',
  glob: 'Glob',
  skill: 'Skill',
  'web-fetch': 'WebFetch'
}

/**
 * One tick, described without any CLI's flags (T545 D6). Pure: the worker's adapter turns it into
 * a process (`runHeadless`), so the permission decisions here hold for every client.
 */
export function tickPlan(worker: Worker, ctx: TickContext): TickPlan {
  const workerPrompt = migrateLegacySkillMentions(worker.prompt)
  const carried =
    worker.carryLastResult && ctx.lastResult
      ? `Last run: ${ctx.lastResult}\n\n${workerPrompt}`
      : workerPrompt
  const prompt =
    ctx.triggerLine && TRIGGER_LINE_RE.test(ctx.triggerLine)
      ? `${ctx.triggerLine}\n\n${carried}`
      : carried
  const mode = worker.mode === 'act' ? 'act' : 'observe'
  // `extraReadCommands` is deliberately not consulted: observe has no shell (BUG-164).
  // Only the literal `true` opts in to the network (BUG-166).
  const tools: NeutralTool[] =
    mode === 'act'
      ? []
      : [...OBSERVE_TICK_TOOLS, ...(worker.allowNetwork === true ? OBSERVE_TICK_NETWORK_TOOLS : [])]
  return {
    prompt,
    ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
    model: worker.model,
    effort: worker.effort,
    mode,
    tools,
    ...(ctx.mcpConfigPath
      ? {
          mcp: {
            configPath: ctx.mcpConfigPath,
            server: MCP_SERVER_NAMES[0],
            allowVerbs: OBSERVE_TICK_VERBS
          }
        }
      : {}),
    ...(worker.systemPrompt
      ? { systemPrompt: migrateLegacySkillMentions(worker.systemPrompt) }
      : {}),
    ...(ctx.askResult ? { appendSystemPrompt: RESULT_INSTRUCTION } : {}),
    ...(ctx.companionPluginDir ? { companionPluginDir: ctx.companionPluginDir } : {}),
    ...(ctx.pluginDir ? { skillsPluginDir: ctx.pluginDir } : {}),
    ...(ctx.hookSettingsJson ? { hookSettingsJson: ctx.hookSettingsJson } : {})
  }
}

/**
 * The complete argv for one tick, minus the binary. Pure on purpose: every
 * permission decision in the spec is an assertion in `tests/scheduler-argv.ts`
 * with nothing spawned, so the security contract is a test rather than a
 * comment. Claude Code's spelling of {@link tickPlan}; `tests/scheduler-tick-characterization.test.ts`
 * pins it byte for byte to the argv every Claude worker had before T545 D6.
 */
export function tickArgv(worker: Worker, ctx: TickContext): string[] {
  return claudeTickArgv(tickPlan(worker, ctx))
}

/** T545 D6: a {@link TickPlan} as a `claude -p` argv. The Claude adapter's `runHeadless` uses it. */
export function claudeTickArgv(plan: TickPlan): string[] {
  const flags: string[] = []

  if (plan.companionPluginDir) flags.push(...headlessFlag.pluginDir(plan.companionPluginDir))
  if (plan.skillsPluginDir) flags.push(...headlessFlag.pluginDir(plan.skillsPluginDir))

  // Born lean: the user's MCP servers and settings are dropped, and the Harnu
  // preamble is never injected — it describes UI a headless tick cannot use.
  flags.push(...headlessFlag.strictMcpConfig())
  if (plan.mcp) flags.push(...headlessFlag.mcpConfig(plan.mcp.configPath))
  flags.push(...headlessFlag.settingSources(''))
  flags.push(...headlessFlag.noSessionPersistence())
  if (plan.sessionId) flags.push(...headlessFlag.sessionId(plan.sessionId))
  // Always `json` (BUG-115). The alternative branch selected `stream-json` for
  // a `keepTranscript` field nothing ever consumed — no transcript was written
  // anywhere — while `runFromResult` parses the LAST line of stdout as the
  // whole document, which for a stream is one event, not the result. A flag
  // that only made the reader wrong is not an option worth keeping.
  flags.push(...headlessFlag.outputFormat('json'))

  if (plan.mode === 'act') {
    flags.push(...headlessFlag.permissionMode('bypassPermissions'))
    if (plan.mcp) flags.push(...headlessFlag.allowedTools(ALLOWED_TOOLS_RULES))
    flags.push(...headlessFlag.disallowedTools(ACT_TOOLS_DENY))
  } else {
    const builtIns = plan.tools.map((t) => CLAUDE_TOOL_NAMES[t])
    const allow = [...builtIns]
    // The built-in tool set is an allowlist, not "everything minus a deny list".
    flags.push(...headlessFlag.tools(builtIns))
    if (plan.mcp) allow.push(...underAllServerNames(plan.mcp.allowVerbs))
    flags.push(...headlessFlag.allowedTools(allow))
    // Denying the non-allowed Harnu verbs by name, not just leaving them unallowed, drops them
    // from the roster the CLI shows the model: an unallowed verb is otherwise still listed and
    // only refused when called.
    const deny = [...OBSERVE_TOOLS_DENY]
    if (!plan.tools.includes('web-fetch')) deny.push(...OBSERVE_NETWORK_TOOLS)
    if (plan.mcp) {
      const allowed = plan.mcp.allowVerbs
      deny.push(...underAllServerNames(CATALOG_VERBS.filter((verb) => !allowed.includes(verb))))
    }
    flags.push(...headlessFlag.disallowedTools(deny))
  }

  if (plan.systemPrompt) flags.push(...headlessFlag.systemPrompt(plan.systemPrompt))
  if (plan.appendSystemPrompt)
    flags.push(...headlessFlag.appendSystemPrompt(plan.appendSystemPrompt))

  // The prompt goes last, after a `--` end-of-options separator (`at: 'end'`):
  // `prompt` is free text an operator can edit to anything, and `-p` takes no
  // value, so it lands as a bare positional. Without `--` a prompt that happens
  // to equal a real flag (e.g. `--dangerously-skip-permissions`) is parsed as
  // that flag instead of literal text — confirmed against the live `claude`
  // binary. Same fix as `claude-args.ts`'s `prePrompt` (`OPTIONS_END`).
  const argv = headlessArgv({
    model: plan.model,
    effort: plan.effort,
    prompt: { at: 'end', text: plan.prompt },
    flags
  })

  // Harnu's own hooks, injected as an inline `--settings` source (BUG-111). A
  // tick runs with `--setting-sources ''`, which drops the user's
  // `settings.json` and with it the globally-installed Harnu hooks, so without
  // this a tick is invisible to the Hook Bridge in BOTH modes. `act` is the
  // mode that needs it most — nothing else observes an unattended writer — but
  // `observe` has no second net either, and the blob is loopback-only,
  // observation-only and read-only with respect to disk, so it costs nothing
  // to give both. `injectHookSettings` is separator-aware: it rewrites only
  // the option portion and re-appends the `--` and the prompt untouched.
  if (plan.hookSettingsJson) return injectHookSettings(argv, plan.hookSettingsJson)

  return argv
}

// ── skill mentions (T305) ───────────────────────────────────────────────────

/**
 * One `/skill` mention inside a worker's prompt.
 *
 * The `/` must sit at a WORD BOUNDARY — start of the string or right after
 * whitespace. A prompt is full of paths (`src/main/`, `docs/user/`), and a
 * naive `/` would turn every one of them into a mention (and, in the form,
 * would pop the autocomplete open on every path the operator types).
 *
 * A namespace is part of the name: `harnu:mission` and `dtk:review` are as real
 * a mention as `land-prs`, so the separator is captured rather than ending the
 * match.
 */
export const SKILL_MENTION_RE =
  /(?:^|\s)\/([A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9][A-Za-z0-9._-]*)?)/g

/**
 * Rewrite pre-rename `/capy:<skill>` mentions to `/harnu:<skill>`.
 *
 * The staged plugin is now named `harnu`, so the CLI no longer knows a `capy:`
 * namespace: a persisted worker prompt that still says `/capy:mission` would reach
 * the model as a command nothing answers to. Applied to the text handed to the
 * CLI at spawn time (the stored prompt is the operator's and is left alone); the
 * same word-boundary rule as `SKILL_MENTION_RE`, so a path like `src/capy:x` is
 * not touched.
 */
export function migrateLegacySkillMentions(prompt: string): string {
  return prompt.replace(/(^|\s)\/capy:(?=[A-Za-z0-9])/g, '$1/harnu:')
}

/**
 * The skills a prompt names, de-duplicated, in first-appearance order.
 *
 * **This is a VIEW of the prompt string, never state stored beside it.** The
 * form recomputes it on every render and the tick recomputes it from the same
 * string at spawn time, which is what makes "delete the text, lose the skill"
 * and "type the name by hand, gain the skill" true by construction. A
 * `skills: string[]` persisted on `Worker` would drift from the prompt the
 * first time anyone edited it without the picker — the exact bug this shape
 * makes unrepresentable.
 *
 * A trailing `.` or `-` is trimmed: `use /land-prs.` names `land-prs`, not
 * `land-prs.` — sentence punctuation is not part of a skill id.
 */
export function parseSkillMentions(prompt: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of prompt.matchAll(SKILL_MENTION_RE)) {
    const name = m[1].replace(/[.\-_]+$/, '')
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}
