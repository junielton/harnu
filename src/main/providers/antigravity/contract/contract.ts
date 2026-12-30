/**
 * Antigravity CLI's contract (T545 E2, ADR-0028 §8 and §9, spec §5.11): the version it was tested
 * against and the **declared usage**, the part of `agy`'s surface Harnu depends on.
 *
 * Three readers, as for Copilot (`../../copilot/contract/contract.ts`):
 *  - the probe (`../probe.ts`) turns a capability off when the installed CLI no longer lists a
 *    flag or subcommand that capability `gates` on;
 *  - `tests/antigravity-contract.test.ts` checks, on every PR, that the declared usage is in the
 *    surface snapshot (`surface.json`) and that the snapshot is what the committed 1.6.2 help
 *    pages (`tests/fixtures/antigravity/1.6.2/`) parse to;
 *  - the drift watcher (`scripts/provider-drift/antigravity-drift.ts`, run daily by
 *    `.github/workflows/provider-drift.yml`) diffs the latest release's surface against the snapshot.
 *
 * `agy` is closed source, ships nearly every day, and its help names no hook list, so the hook
 * events below are observation only. What Harnu relies on that only a signed-in run can see is in
 * {@link ANTIGRAVITY_BEHAVIOUR_PINS}, with its evidence: a maintainer re-checks them by hand before
 * raising the tested range past a minor version (plan D-8).
 *
 * Only what a vendor help page or a probe (A6, E0) recorded is declared here: nothing unverified.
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
export type AntigravityGate =
  | 'resume'
  | 'answersApprovals'
  | 'toolCallGate'
  | 'instructionInjection'
  | 'launch.effort'
  | 'launch.postures'

/**
 * The version `surface.json` was captured from and the behaviour pins were last re-checked on,
 * signed in (2026-12-22, `docs/studies/T545-E6-antigravity-1.6.1-pins.md`).
 */
export const ANTIGRAVITY_TESTED_VERSION = '1.6.2'

/**
 * The versions the contract was verified against. `min` is 1.5.30 because before it a
 * `PreToolUse` reply of `{}` denied the call (vendor changelog, 1.5.30), and `{}` is Harnu's
 * "no decision". A newer release is "outside the tested range" until a maintainer reviews its drift
 * report and raises `max`; past a minor version only after the pins below are re-checked signed in.
 */
export const ANTIGRAVITY_TESTED_RANGE = { min: '1.5.30', max: '1.6.2' } as const

/**
 * The subcommands whose own help is part of the snapshot (top level is always read). The drift
 * watcher reads them all; the runtime probe reads only {@link ANTIGRAVITY_PROBE_SUBCOMMANDS}.
 */
export const ANTIGRAVITY_SURFACE_SUBCOMMANDS = ['conversations', 'mcp', 'plugin'] as const

const LAUNCH = 'providers/antigravity/adapter.ts (launch and resume, T545 E3)'
const CATALOG = 'providers/antigravity/launch-catalog.ts (T545 E7)'

/** A declared flag, with the release that added it when that is newer than the snapshot. */
export type AntigravityFlag = DeclaredFlag<AntigravityGate> & {
  /** A release older than this cannot have dropped the flag: it never had it. */
  since?: string
}

export const ANTIGRAVITY_DECLARED_FLAGS: readonly AntigravityFlag[] = [
  {
    flag: '--no-server',
    usedBy: `${LAUNCH}: every Harnu launch and resume runs standalone, never inside a shared CLI server (plan E6-2)`,
    since: '1.6.0'
  },
  {
    flag: '--conversation',
    usedBy: `${LAUNCH}: resume, as --conversation=<id> (E0, P-9)`,
    gates: ['resume']
  },
  {
    flag: '--prompt-interactive',
    usedBy: `${LAUNCH}: the first prompt, as one --prompt-interactive=<prompt> argument (plan D-3)`
  },
  { flag: '--model', usedBy: `${LAUNCH}: the model (choices from \`agy models\`)` },
  {
    flag: '--effort',
    usedBy: `${LAUNCH}: none|low|medium|high|xhigh|max`,
    gates: ['launch.effort']
  },
  {
    flag: '--mode',
    usedBy: `${LAUNCH}: the accept-edits, auto and plan postures`,
    gates: ['launch.postures']
  },
  {
    flag: '--dangerously-skip-permissions',
    usedBy: `${LAUNCH}: the bypass posture`,
    gates: ['launch.postures']
  },
  {
    flag: '--settings',
    usedBy: `${LAUNCH}: the ask posture, as one --settings=<ANTIGRAVITY_ASK_SETTINGS> argument (plan E7-1)`
  },
  { flag: '--add-dir', usedBy: CATALOG },
  { flag: '--agent', usedBy: CATALOG },
  { flag: '--sandbox', usedBy: CATALOG },
  // `agy --version` prints the version but the help does not list it (1.5.30).
  { flag: '--version', usedBy: 'providers/antigravity/cli.ts (version probe)', listed: false }
]

/*
 * Windows (T545 E10). Read from the vendor's docs and changelog, never run on a Windows machine
 * (`docs/dev/windows-check-T545-antigravity.md`, W-2 and W-4):
 *  - the CLI installs as `%LOCALAPPDATA%\agy\bin\agy.exe` (`cli.ts`);
 *  - it keeps `.gemini` under `%USERPROFILE%` (`paths.ts`);
 *  - it runs hook commands through `cmd.exe` (changelog 1.5.8), so Harnu's group names PowerShell
 *    (`hook-file.ts`).
 * The tested range above says nothing about Windows.
 */

export const ANTIGRAVITY_DECLARED_COMMANDS: readonly DeclaredCommand<AntigravityGate>[] = [
  {
    command: 'changelog',
    usedBy:
      'scripts/provider-drift/antigravity-drift.ts: the release notes saved beside each drift report (plan, release cadence item 6)'
  }
]

/**
 * The subcommands whose help the runtime probe must read: those a declared command path goes
 * through. Empty while every declared command is top level, so a probe runs `--version` and
 * `--help` only.
 */
export const ANTIGRAVITY_PROBE_SUBCOMMANDS: readonly string[] = [
  ...new Set(
    ANTIGRAVITY_DECLARED_COMMANDS.map((c) => c.command.split(' '))
      .filter((parts) => parts.length > 1)
      .map((parts) => parts.slice(0, -1).join(' '))
  )
]

const HOOKS = 'providers/antigravity/hook-events.ts (T545 E4)'

/**
 * The hook events E0 saw fire on 1.5.30, each with a scrubbed payload in
 * `tests/fixtures/antigravity/1.5.30/hooks/`. `agy`'s help lists no hooks, so neither the probe nor
 * the watcher can see them; E6 checks each body against its pinned shape at runtime instead.
 * `UserPromptSubmit` is documented but never fired from a workspace `hooks.json` (E0, P-6), so it
 * is not declared.
 *
 * Where Harnu subscribes to them (E4, `../hook-file.ts`): one group named `harnu` in the global
 * `~/.gemini/config/hooks.json`. What backs that file's shape is not all the same kind:
 *  - **Run live twice:** the workspace `.agents/hooks.json` form, with event keys and `command`
 *    handlers carrying a `timeout` in seconds, was loaded by `agy` in A6 (1.5.25) and in E0 (1.5.30).
 *    Those probe files were not committed.
 *  - **Run live in E4 (1.5.30, 2026-12-13):** the global location, a named group beside another
 *    tool's group, and the `{ matcher, hooks }` entries of `PreToolUse` and `PostToolUse`
 *    (docs/studies/T545-E4-antigravity-live-check.md). That run turned `toolCallGate` on (plan D-7).
 *  - **Vendor docs only:** the group's `enabled` key (antigravity.google/docs/hooks, read 2026-12-13).
 *    Harnu reads it but has never seen `agy` honour `enabled: false`.
 */
export const ANTIGRAVITY_DECLARED_HOOK_EVENTS: readonly DeclaredHookEvent<AntigravityGate>[] = [
  {
    event: 'SessionStart',
    usedBy: `${HOOKS}: binding (first prompt only, never on resume) and Harnu's environment doc (E8)`,
    gates: ['instructionInjection']
  },
  {
    event: 'PreToolUse',
    usedBy: `${HOOKS}: the Approval Inbox`,
    gates: ['answersApprovals', 'toolCallGate']
  },
  { event: 'PostToolUse', usedBy: `${HOOKS}: task state` },
  {
    event: 'PreInvocation',
    usedBy: `${HOOKS}: task state, and the first event of a resumed conversation`
  },
  { event: 'PostInvocation', usedBy: `${HOOKS}: task state` },
  { event: 'Stop', usedBy: `${HOOKS}: task state (fullyIdle, terminationReason)` }
]

const TAB = 'providers/antigravity/config-descriptor.ts (T545 E7)'
const ASK = 'providers/antigravity/launch-args.ts: the ask posture, through --settings (E7-1)'
const TAB_AND_ASK = `${TAB}; ${ASK}`
const READ_ONLY =
  'providers/antigravity/config-descriptor.ts: shown read-only, never written (plan E7-2)'

/**
 * The `settings.json` keys Harnu relies on: the ones the config tab edits, the two the Ask posture
 * sets and the two the tab only shows. `agy`'s help documents no key list, so the drift job compares
 * them with the top-level properties of the vendor's settings schema (`settings-schema.ts`, E7-3).
 */
export const ANTIGRAVITY_DECLARED_CONFIG_KEYS: readonly DeclaredConfigKey<AntigravityGate>[] = [
  { key: 'model', usedBy: TAB },
  { key: 'agentMode', usedBy: TAB_AND_ASK },
  { key: 'toolPermission', usedBy: TAB_AND_ASK },
  { key: 'allowNonWorkspaceAccess', usedBy: TAB },
  { key: 'enableTerminalSandbox', usedBy: TAB },
  { key: 'notifications', usedBy: TAB },
  { key: 'showThinking', usedBy: TAB },
  { key: 'verbosity', usedBy: TAB },
  { key: 'colorScheme', usedBy: TAB },
  { key: 'editorMode', usedBy: TAB },
  { key: 'historySize', usedBy: TAB },
  { key: 'permissions', usedBy: READ_ONLY },
  { key: 'trustedWorkspaces', usedBy: READ_ONLY }
]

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

const A6 = 'docs/studies/T545-A6-antigravity-cli-checks.md'
const E0 = 'docs/studies/T545-E0-antigravity-probes.md'

export const ANTIGRAVITY_BEHAVIOUR_PINS: readonly BehaviourPin[] = [
  {
    id: 'auto-approve-grants-past-policy',
    observed:
      'A PreToolUse reply of auto_approve ran a call that agentMode accept-edits with toolPermission request-review refuses (print mode), and ran it with no prompt in the TUI.',
    evidence: `${A6}, check 5`,
    version: '1.5.25'
  },
  {
    id: 'deny-blocks-before-execution',
    observed:
      'A PreToolUse reply of deny (exit 0) blocks the call before it runs: the target file was untouched.',
    evidence: `${A6}, check 6; ${E0}, P-4`,
    version: '1.5.30'
  },
  {
    id: 'auto-approve-overrides-ask-rule',
    observed: 'auto_approve ran a call an explicit permissions.ask rule (command(rm*)) covers.',
    vendorSays: 'auto_approve honours explicit user rules.',
    evidence: `${A6}, check 7`,
    version: '1.5.25'
  },
  {
    id: 'session-start-inject-steps',
    observed:
      'SessionStart injectSteps reaches the model as a SYSTEM_MESSAGE step ("injected by a SessionStart hook"), after the first user turn.',
    evidence: `${A6}, check 8`,
    version: '1.5.25'
  },
  {
    id: 'session-start-on-first-prompt',
    observed:
      'SessionStart fires at the first prompt, not when the TUI opens: a freshly opened, idle session has sent no hook and written no per-session file.',
    evidence: `${A6}, check 12; ${E0}, P-7`,
    version: '1.5.30'
  },
  {
    id: 'pre-tool-use-fails-open',
    observed:
      'Every PreToolUse hook error lets the call run in the default mode: exit 1, exit 2, exit 2 with a deny printed, empty output, malformed JSON, an unknown decision, and a hook past its own timeout. Only exit 0 with {"decision":"deny"} blocks. A hook timeout (seconds) is honoured.',
    vendorSays:
      'User and workspace PreToolUse hooks fail open on execution errors; safety gates must exit 0 with {"decision": "deny"} (changelog 1.5.25).',
    evidence: `${E0}, P-4 (print mode, signed in)`,
    version: '1.5.30'
  },
  {
    id: 'reply-table',
    observed:
      "Under toolPermission request-review only auto_approve let the call run; allow, ask and {} left agy's own check (refused headless); force_ask and deny_unless_prior_grant blocked. In the default mode {}, allow and ask ran.",
    vendorSays: 'allow allows the call automatically (the hooks doc shipped with the CLI).',
    evidence: `${E0}, P-5 (print mode, signed in)`,
    version: '1.5.30'
  },
  {
    id: 'no-session-start-on-resume',
    observed:
      '--conversation=<id> resumes, and SessionStart does not fire again: the first event is PreInvocation with the same conversationId. A resumed conversation also runs its original workspace hooks. An unknown id exits 1.',
    evidence: `${E0}, P-9 (print mode, signed in)`,
    version: '1.5.30'
  }
]
