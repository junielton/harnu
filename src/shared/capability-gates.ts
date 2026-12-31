/**
 * The feature-to-capability table of ADR-0028 §8, as one pure function (T545 C2).
 *
 * Every feature above the adapter line reads its gate here instead of asking which provider a
 * session runs. A feature whose flag is off is hidden, refused, or reads `unknown`; it never shows a
 * confident wrong answer (RFC §5.6). `whenOff` names the right-hand column of the table, so D2 can
 * implement each behaviour against one value. `tests/capability-gates.test.ts` holds one case per
 * row that turns the flag off.
 *
 * Not here: the Config tab, which reads the adapter's config descriptor (RFC §5.13). The manifest of
 * §9 has no such field, so the row lands with that descriptor.
 */
import type { CapabilityManifest, Posture, ProviderId } from './agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from './session-id'

/** What a feature does when its flag is off: the right-hand column of the table. */
export type WhenOff =
  | 'hidden'
  | 'unknown'
  | 'refused'
  | 'never-parked'
  | 'approvals-in-client'
  | 'own-sessions-only'
  | 'not-delivered'
  | 'not-registered'
  | 'no-children'

export type Gate = { on: true } | { on: false; whenOff: WhenOff }

export interface CapabilityGates {
  /** Fork menu item, fork from a card. */
  fork: Gate
  /** Hibernation (park and wake), resume after restart. */
  resume: Gate
  /** Task-state dot after a restart, before any live event. */
  taskStateAfterRestart: Gate
  /** The "no signal" deadline: always declared, so a number, never a gate. */
  noSignalDeadlineMs: number
  approvalInbox: Gate
  /** `orchestrator_arm` and the orchestrator guard. */
  orchestratorGuard: Gate
  observeWorker: Gate
  actWorker: Gate
  /** Usage panels, footer cost and context. */
  usagePanels: Gate
  /** Per-model usage history, plan cockpit. */
  usageHistory: Gate
  activeElsewhere: Gate
  /** `message_session`, `deliverMessage`. */
  messageSession: Gate
  environmentDoc: Gate
  mcpVerbs: Gate
  subagentChildren: Gate
  /** The effort field of the launch form. */
  effortField: Gate
  /** The tool allow and deny fields of the launch form (T545 D5): hidden when `toolRestriction` is `none`. */
  toolFields: Gate
  /** The model field: a list, or free text. Always shown; its choices come from the adapter. */
  modelChoices: string[] | 'free-text'
  /** The postures the permission field lists; any other is hidden. */
  postures: Posture[]
  companionMod: Gate
  bundledSkills: Gate
  modsAudit: Gate
  statusLine: Gate
}

/**
 * Providers that may run an `act` Scheduler worker, until RFC §10 item 12 decides otherwise:
 * only the provider a bare session id means (Claude).
 */
const ACT_WORKER_PROVIDERS: readonly ProviderId[] = [DEFAULT_SESSION_PROVIDER]

/**
 * Providers whose sessions Harnu holds to the orchestrator guard (T545 D2). The guard is `guard.mjs`, a
 * Claude `PreToolUse` hook command: another client's tool calls reach the hook bridge, whose resolvers
 * are Sentinel and the Approval Inbox, and nothing there reads `armed.json`. Until a bridge resolver
 * enforces the guard, a client's `toolCallGate` alone would show an Orchestrator badge on a session whose
 * edits still go through, so the guard is offered only where it holds.
 * Codex is not in it: Promote comes per session, once its hook is trusted ({@link withToolCallGate}, T545 F6).
 */
const GUARD_ENFORCED_PROVIDERS: readonly ProviderId[] = [DEFAULT_SESSION_PROVIDER]

const ON: Gate = { on: true }
const gate = (on: boolean, whenOff: WhenOff): Gate => (on ? ON : { on: false, whenOff })

export function capabilityGates(m: CapabilityManifest): CapabilityGates {
  return {
    fork: gate(m.fork, 'hidden'),
    resume: gate(m.resume, 'never-parked'),
    taskStateAfterRestart: gate(m.transcriptTruth, 'unknown'),
    noSignalDeadlineMs: m.liveness.firstEventMs,
    approvalInbox: gate(m.answersApprovals, 'approvals-in-client'),
    orchestratorGuard: gate(
      m.toolCallGate !== 'none' && GUARD_ENFORCED_PROVIDERS.includes(m.provider),
      'refused'
    ),
    observeWorker: gate(
      m.headless && m.toolRestriction === 'allowlist' && m.toolRestrictionExact,
      'refused'
    ),
    actWorker: gate(ACT_WORKER_PROVIDERS.includes(m.provider), 'refused'),
    usagePanels: gate(m.usage !== 'none', 'hidden'),
    usageHistory: gate(m.usage === 'history', 'hidden'),
    activeElsewhere: gate(m.externalSessions !== 'none', 'own-sessions-only'),
    messageSession: gate(m.receivesMessages, 'refused'),
    // `replace` reads as `none` (ADR-0028 §9).
    environmentDoc: gate(m.instructionInjection === 'append', 'not-delivered'),
    mcpVerbs: gate(m.mcpRegistration === 'launch', 'not-registered'),
    subagentChildren: gate(m.subagents === 'children', 'no-children'),
    effortField: gate(m.launch.effort, 'hidden'),
    toolFields: gate(m.toolRestriction !== 'none', 'hidden'),
    modelChoices: m.launch.models,
    postures: [...m.launch.postures],
    companionMod: gate(m.extensions.includes('companion-mod'), 'hidden'),
    bundledSkills: gate(m.extensions.includes('bundled-skills'), 'hidden'),
    modsAudit: gate(m.extensions.includes('mods-audit'), 'hidden'),
    statusLine: gate(m.extensions.includes('status-line'), 'hidden')
  }
}

/**
 * The gates of one session started with no way for Harnu to answer it (T545 E10): its approvals are
 * the client's for as long as it lives, whatever the client's manifest says by then.
 */
export function withApprovalsInClient(gates: CapabilityGates): CapabilityGates {
  return {
    ...gates,
    approvalInbox: gate(false, 'approvals-in-client'),
    orchestratorGuard: gate(false, 'refused')
  }
}

/**
 * The gates of one session whose client asks Harnu before each of its tool calls (T545 F6), which the
 * client's manifest cannot say for every session: the guard can hold this one.
 */
export function withToolCallGate(gates: CapabilityGates): CapabilityGates {
  return { ...gates, orchestratorGuard: ON }
}

/**
 * The manifest of a client Harnu knows nothing about yet: a row whose client is unknown, disabled
 * or not probed (T545 D2, D-2). Every capability is off, so such a row offers no feature and its dot
 * reads `unknown`: it never borrows the default client's features.
 */
export const ALL_OFF_MANIFEST: CapabilityManifest = Object.freeze({
  provider: '',
  cliVersion: null,
  testedRange: { min: '', max: '' },
  withinTestedRange: false,
  mintsSessionId: false,
  resume: false,
  fork: false,
  transcriptTruth: false,
  usage: 'none',
  toolRestriction: 'none',
  toolRestrictionExact: false,
  toolCallGate: 'none',
  instructionInjection: 'none',
  mcpRegistration: 'none',
  headless: false,
  answersApprovals: false,
  externalSessions: 'none',
  receivesMessages: false,
  subagents: 'none',
  liveness: { firstEventMs: 30_000 },
  launch: { models: 'free-text', effort: false, postures: [] },
  extensions: []
}) as CapabilityManifest

/**
 * What the renderer assumes of the default client in the first moments after a reload, before the
 * client list answers (T545 D2): every feature on, as before the adapter seam, so the dots and menus
 * of Claude's rows never blink to `unknown` while the list loads. Only the default client gets it; a
 * row of any other client with no info reads {@link ALL_OFF_MANIFEST}.
 */
export const DEFAULT_CLIENT_BEFORE_LOAD: CapabilityManifest = Object.freeze({
  ...ALL_OFF_MANIFEST,
  provider: DEFAULT_SESSION_PROVIDER,
  mintsSessionId: true,
  resume: true,
  fork: true,
  transcriptTruth: true,
  usage: 'history',
  toolRestriction: 'allowlist',
  toolRestrictionExact: true,
  toolCallGate: 'per-call',
  instructionInjection: 'append',
  mcpRegistration: 'launch',
  headless: true,
  answersApprovals: false,
  externalSessions: 'all',
  receivesMessages: true,
  subagents: 'children',
  launch: {
    models: 'free-text',
    effort: true,
    postures: ['ask', 'accept-edits', 'auto', 'read-only', 'plan', 'bypass']
  },
  extensions: ['companion-mod', 'bundled-skills', 'mods-audit', 'status-line']
}) as CapabilityManifest
