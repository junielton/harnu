/**
 * Copilot CLI's contract (T545 D1, ADR-0028 §8 and §9, spec §5.11): the version it was tested
 * against and the **declared usage**, the part of the CLI's surface Harnu depends on.
 *
 * Three readers, as for Claude (`../../claude/contract/contract.ts`):
 *  - the probe (`../probe.ts`) turns a capability off when the installed CLI no longer lists a
 *    flag or subcommand that capability `gates` on;
 *  - `tests/copilot-contract.test.ts` checks, on every PR, that the declared usage is in the
 *    surface snapshot (`surface.json`) and that the argv the adapter builds uses only declared flags;
 *  - the drift watcher (`scripts/provider-drift/copilot-drift.ts`, run daily by
 *    `.github/workflows/provider-drift.yml`) diffs the latest release's surface against the snapshot.
 *
 * Copilot is closed source and its help names no hook list, so the hook events below are observation
 * only: nothing can check them without a signed-in CLI. The behaviours Harnu relies on that differ
 * from the vendor's own page are pinned in {@link COPILOT_BEHAVIOUR_PINS}, with their evidence, so a
 * maintainer re-checks them by hand before raising the tested range.
 *
 * Pure data: no Node or Electron import, so the drift script loads it as is.
 */
import type {
  DeclaredCommand,
  DeclaredConfigKey,
  DeclaredFlag,
  DeclaredHookEvent
} from '../../contract/surface-core'

/** A manifest capability a declared item gates. The probe switches it off when the item is gone. */
export type CopilotGate =
  | 'mintsSessionId'
  | 'resume'
  | 'answersApprovals'
  | 'toolCallGate'
  | 'toolRestriction'
  | 'toolRestrictionExact'
  | 'launch.effort'
  | 'launch.postures'
  | 'headless'
  | 'receivesMessages'

/** The version `surface.json` and the A4 and D1 probes were captured from. */
export const COPILOT_TESTED_VERSION = '1.0.124'

/**
 * The versions the contract was verified against. A newer release is "outside the tested range"
 * until a maintainer reviews its drift report, re-checks the pins below, and raises `max`.
 */
export const COPILOT_TESTED_RANGE = { min: '1.0.124', max: '1.0.124' } as const

/** The subcommands whose own `--help` is part of the surface (top level is always read). */
export const COPILOT_SURFACE_SUBCOMMANDS = ['plugin'] as const

const LAUNCH = 'providers/copilot/adapter.ts (launch and resume)'
const TICK = 'providers/copilot/headless-args.ts (an observe automation run, T545 D6)'

/** Where the D5 launch options come from. */
const CATALOG = 'providers/copilot/launch-catalog.ts'

export const COPILOT_DECLARED_FLAGS: readonly DeclaredFlag<CopilotGate>[] = [
  { flag: '--session-id', usedBy: `${LAUNCH}: the minted id`, gates: ['mintsSessionId'] },
  { flag: '--resume', usedBy: `${LAUNCH}: resume`, gates: ['resume'] },
  {
    flag: '--plugin-dir',
    usedBy: `${LAUNCH}: Harnu's hook plugin (approvals and task state; a message waits for its idle)`,
    gates: ['answersApprovals', 'toolCallGate', 'receivesMessages']
  },
  {
    flag: '--available-tools',
    usedBy: `${TICK}: the exact allowlist (A4 checks 7 and 8)`,
    gates: ['toolRestriction', 'toolRestrictionExact', 'headless']
  },
  {
    flag: '--no-auto-update',
    usedBy: `${LAUNCH} and ${TICK}: keep the tested binary (spec §9)`,
    gates: ['headless']
  },
  { flag: '--model', usedBy: `${LAUNCH} and ${TICK}`, gates: ['headless'] },
  {
    flag: '--reasoning-effort',
    usedBy: LAUNCH,
    gates: ['launch.effort']
  },
  { flag: '--prompt', usedBy: `${TICK}: print mode`, gates: ['headless'] },
  { flag: '--output-format', usedBy: `${TICK}: JSONL output`, gates: ['headless'] },
  { flag: '--no-ask-user', usedBy: `${TICK}: nobody answers a question form`, gates: ['headless'] },
  {
    flag: '--disable-builtin-mcps',
    usedBy: `${TICK}: no GitHub MCP server started for a tick; ${CATALOG}: no built-in MCP servers`,
    gates: ['headless']
  },
  {
    flag: '--additional-mcp-config',
    usedBy: `${TICK}: Harnu's observer-scoped verbs, from a file; ${LAUNCH}: an agent's session reads its messages (T545 D7)`,
    gates: ['headless', 'receivesMessages']
  },
  {
    flag: '--yolo',
    usedBy: `${TICK}: runs the allowlisted tools without a prompt; safe only under --available-tools`,
    gates: ['headless']
  },
  { flag: '--interactive', usedBy: `${LAUNCH}: the first prompt (T545 D3)` },
  { flag: '--plan', usedBy: `${LAUNCH}: the plan posture`, gates: ['launch.postures'] },
  { flag: '--allow-all', usedBy: `${LAUNCH}: the bypass posture`, gates: ['launch.postures'] },
  { flag: '--version', usedBy: 'providers/copilot/probe.ts (version probe)' },
  // T545 D5: the launch options the form offers (`launch-catalog.ts`).
  { flag: '--add-dir', usedBy: `${CATALOG}: more directories` },
  { flag: '--agent', usedBy: `${CATALOG}: a custom agent` },
  { flag: '--no-custom-instructions', usedBy: `${CATALOG}: skip AGENTS.md and related files` },
  {
    flag: '--allow-tool',
    usedBy: `${CATALOG}: tool allow rules; ${LAUNCH}: an agent's session reads its messages without a prompt (T545 D7)`,
    gates: ['toolRestriction', 'receivesMessages']
  },
  { flag: '--deny-tool', usedBy: `${CATALOG}: tool deny rules`, gates: ['toolRestriction'] },
  { flag: '--experimental', usedBy: `${CATALOG}: experimental features on` },
  { flag: '--no-experimental', usedBy: `${CATALOG}: experimental features off` },
  { flag: '--log-level', usedBy: `${CATALOG}: log level` }
]

export const COPILOT_DECLARED_COMMANDS: readonly DeclaredCommand<CopilotGate>[] = [
  {
    command: 'plugin',
    usedBy: "the plugin system that loads Harnu's hook plugin from --plugin-dir",
    gates: ['answersApprovals', 'toolCallGate']
  },
  {
    command: 'plugin list',
    usedBy: "docs/dev/provider-drift.md: the hand check that Harnu's plugin loads",
    gates: ['answersApprovals', 'toolCallGate']
  }
]

const PLUGIN_HOOKS = 'providers/copilot/hook-plugin.ts'

/**
 * The hook events Harnu's plugin subscribes to. Copilot's help lists none, so neither the probe
 * nor the watcher can see them (the surface's `hookEvents` stays null): they are re-checked by hand.
 */
export const COPILOT_DECLARED_HOOK_EVENTS: readonly DeclaredHookEvent<CopilotGate>[] = [
  {
    event: 'preToolUse',
    usedBy: `${PLUGIN_HOOKS} (Approval Inbox, guard)`,
    gates: ['toolCallGate']
  },
  {
    event: 'permissionRequest',
    usedBy: `${PLUGIN_HOOKS} (Approval Inbox)`,
    gates: ['answersApprovals']
  },
  { event: 'postToolUse', usedBy: `${PLUGIN_HOOKS} (task state)` },
  { event: 'sessionStart', usedBy: `${PLUGIN_HOOKS} (task state, liveness)` },
  { event: 'sessionEnd', usedBy: `${PLUGIN_HOOKS} (task state)` },
  { event: 'userPromptSubmitted', usedBy: `${PLUGIN_HOOKS} (task state)` },
  { event: 'agentStop', usedBy: `${PLUGIN_HOOKS} (task state)` }
]

const CONFIG_TAB = 'Settings → Client config (providers/copilot/config-descriptor.ts)'

/**
 * The `settings.json` keys the config tab edits (T545 D5, plan D-9): exactly the known keys of the
 * config descriptor, which `tests/copilot-contract.test.ts` pins. `copilot help config` documents
 * them, so the drift watcher reads the list and a key Copilot drops files a `provider-break`.
 */
export const COPILOT_DECLARED_CONFIG_KEYS: readonly DeclaredConfigKey<CopilotGate>[] = [
  'model',
  'effortLevel',
  'defaultPermissionMode',
  'includeCoAuthoredBy',
  'memory',
  'autoUpdate',
  'theme',
  'banner',
  'renderMarkdown',
  'beep',
  'notifications'
].map((key) => ({ key, usedBy: CONFIG_TAB }))

/** A behaviour Harnu relies on that the vendor does not document, or documents differently. */
export interface BehaviourPin {
  id: string
  /** What was observed on {@link version}. */
  observed: string
  /** What the vendor page says, when it says something else. */
  vendorSays?: string
  /** Where it was measured. */
  evidence: string
  version: string
}

const A4 = 'docs/studies/T545-A4-copilot-cli-checks.md'

/**
 * Copilot's claim on a session it runs: `$COPILOT_HOME/session-state/<id>/inuse.<pid>.lock`,
 * written at spawn (signed in or not, before any prompt) and removed at exit. Undocumented. The
 * adapter's boot signal reads it, because an interactive session sends no hook and writes no
 * `events.jsonl` until the first prompt; without it every idle session would show "no signal".
 * The drift watcher checks it on every release (`scripts/provider-drift/copilot-drift.ts`).
 */
export const COPILOT_SESSION_LOCK = {
  path: 'session-state/<id>/inuse.<pid>.lock',
  /** A lock's file name; `inuse.<pid>.hold`, written beside it, is not one. */
  pattern: /^inuse\.\d+\.lock$/,
  usedBy: 'providers/copilot/adapter.ts (boot signal: liveness and "no signal")'
} as const

export const COPILOT_BEHAVIOUR_PINS: readonly BehaviourPin[] = [
  {
    id: 'http-approval-hook-dropped-without-env',
    observed:
      'Without COPILOT_HOOK_ALLOW_LOCALHOST=1, an http preToolUse or permissionRequest hook to 127.0.0.1 is dropped at load and calls run unguarded, with nothing shown in the session.',
    evidence: `${A4}, check 3`,
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'http-hook-unreachable-denies',
    observed: 'An http approval hook whose listener is down denies every call (ECONNREFUSED).',
    vendorSays: 'An http preToolUse hook fails open on a network error.',
    evidence: `${A4}, check 5`,
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'command-hook-failure-denies',
    observed:
      'A command preToolUse hook that exits non-zero denies the call; one that times out (timeoutSec, default 30) lets it run.',
    evidence: `${A4} (from \`copilot help hooks\`); D1 hook-script tests`,
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'plugin-dir-hooks-load-untrusted',
    observed:
      "A --plugin-dir plugin's hooks/hooks.json loads with no folder-trust prompt, and its command preToolUse deny blocks a call --allow-tool had allowed.",
    evidence: 'D1 probe, 2026-12-09, isolated COPILOT_HOME',
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'mcp-allow-rule-still-asks-permission-request',
    observed:
      "An MCP call --allow-tool '<server>(<tool>)' grants still fires permissionRequest, with the same body as an ungranted one; a preToolUse permissionDecision allow does not grant an MCP call, and a permissionRequest behavior allow does.",
    evidence: 'T545 D7 live check, 2026-12-11, print mode, isolated COPILOT_HOME, stub MCP server',
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'composer-screen-shape',
    observed:
      "On the alternate screen the prompt is a full-width rule from column 0, the composer ('❯ ' then the text, wrapped rows indented two spaces), another rule, then a footer that holds '? help' only while the composer is empty and idle ('@ files/sessions' with text, 'Working' during a turn). A picker or a permission dialog draws its own box and moves the cursor out of the composer. No hook fires when a picker opens.",
    evidence:
      'T545 D7 live check, 2026-12-11, interactive session in Harnu, isolated COPILOT_HOME, tests/fixtures/copilot-composer-screens.json',
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'mcp-tool-name-forms',
    observed:
      'An MCP tool is <server>-<tool> in preToolUse and --available-tools, but <server>/<tool> in permissionRequest.',
    evidence: `${A4}, "Also observed"`,
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'session-id-reuse-resumes',
    observed: 'A --session-id naming an existing session resumes it instead of failing.',
    evidence: `${A4} (from \`copilot --help\`)`,
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'session-lock-at-spawn',
    observed:
      'An interactive session writes session-state/<id>/inuse.<pid>.lock at spawn, signed in or not and before any prompt, and removes it at exit. No hook and no events.jsonl come before the first prompt.',
    evidence:
      "D1, 2026-12-09: through Harnu's PTY signed in (median 1.13 s to the lock), under a pty signed out (median 2.37 s, max 2.43 s); checked on every release by the drift watcher",
    version: COPILOT_TESTED_VERSION
  },
  {
    id: 'disable-all-hooks-disables-plugin-hooks',
    observed:
      "disableAllHooks: true in the primary repository's settings disables user, repository and plugin hooks.",
    evidence: 'D1, from `copilot help config`',
    version: COPILOT_TESTED_VERSION
  }
]
