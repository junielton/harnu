/**
 * Claude Code's contract (T545 C7, ADR-0028 §8 and §9, spec §5.11): the version it was tested
 * against and the **declared usage**, the part of the CLI's surface Harnu depends on.
 *
 * Three readers:
 *  - the probe (`../probe.ts`) turns a capability off when the installed CLI no longer lists a
 *    flag or subcommand that capability `gates` on;
 *  - `tests/claude-contract.test.ts` checks, on every PR, that the declared usage is in the
 *    surface snapshot (`surface.json`) and that the argv the adapter builds uses only declared
 *    flags;
 *  - the drift watcher (`scripts/provider-drift/claude-drift.ts`, run daily by
 *    `.github/workflows/provider-drift.yml`) diffs the latest release's surface against the
 *    snapshot and raises a `provider-break` issue when something declared here disappears.
 *
 * Pure data: no Node or Electron import, so the drift script loads it as is.
 */

/** A manifest capability a declared item gates. The probe switches it off when the item is gone. */
export type ClaudeGate =
  | 'mintsSessionId'
  | 'resume'
  | 'fork'
  | 'headless'
  | 'toolRestriction'
  | 'toolRestrictionExact'
  | 'instructionInjection'
  | 'mcpRegistration'
  | 'launch.effort'
  | 'launch.postures'
  | 'answersApprovals'
  | 'toolCallGate'
  | 'extension:companion-mod'
  | 'extension:bundled-skills'
  | 'extension:mods-audit'

export interface DeclaredFlag {
  /** As `claude --help` spells it, e.g. `--fork-session` or `-p`. */
  flag: string
  /** Where Harnu passes it, for the person reading a drift issue. */
  usedBy: string
  gates?: ClaudeGate[]
  /**
   * False for a flag the CLI accepts but does not list in `--help`. Neither the probe nor the
   * watcher can see it, so it is declared for the record and never checked.
   */
  listed?: false
}

export interface DeclaredCommand {
  /** The command path, e.g. `plugin` or `plugin list`. */
  command: string
  usedBy: string
  gates?: ClaudeGate[]
}

export interface DeclaredHookEvent {
  event: string
  usedBy: string
  gates?: ClaudeGate[]
}

/** The version `surface.json` and the corpus were captured from. */
export const CLAUDE_TESTED_VERSION = '2.1.337'

/**
 * The versions the contract was verified against. One version so far: a newer release is
 * "outside the tested range" until a maintainer reviews its drift report and raises `max`.
 */
export const CLAUDE_TESTED_RANGE = { min: '2.1.337', max: '2.1.337' } as const

/** The subcommands whose own `--help` is part of the surface (top level is always read). */
export const CLAUDE_SURFACE_SUBCOMMANDS = ['plugin'] as const

const BOOT = 'claude-args.ts (folder launch options)'
const HEADLESS = 'claude-headless.ts (Scheduler and Your move headless runs)'

export const CLAUDE_DECLARED_FLAGS: readonly DeclaredFlag[] = [
  { flag: '--session-id', usedBy: 'adapter.ts launch', gates: ['mintsSessionId'] },
  { flag: '--resume', usedBy: 'adapter.ts resume and fork', gates: ['resume', 'fork'] },
  { flag: '--fork-session', usedBy: 'adapter.ts fork', gates: ['fork'] },
  { flag: '-p', usedBy: HEADLESS, gates: ['headless'] },
  { flag: '--output-format', usedBy: HEADLESS, gates: ['headless'] },
  {
    flag: '--tools',
    usedBy: HEADLESS,
    gates: ['toolRestriction', 'toolRestrictionExact']
  },
  { flag: '--strict-mcp-config', usedBy: `${HEADLESS}; ${BOOT}`, gates: ['toolRestrictionExact'] },
  { flag: '--disable-slash-commands', usedBy: HEADLESS },
  { flag: '--system-prompt-file', usedBy: HEADLESS, listed: false },
  { flag: '--no-session-persistence', usedBy: HEADLESS },
  {
    flag: '--append-system-prompt',
    usedBy: `adapter.ts launch instructions; ${BOOT}; ${HEADLESS}`,
    gates: ['instructionInjection']
  },
  { flag: '--system-prompt', usedBy: `${BOOT}; ${HEADLESS}` },
  {
    flag: '--mcp-config',
    usedBy: `pty.ts (Harnu MCP server); ${HEADLESS}`,
    gates: ['mcpRegistration']
  },
  { flag: '--model', usedBy: `${BOOT}; ${HEADLESS}` },
  { flag: '--effort', usedBy: `${BOOT}; ${HEADLESS}`, gates: ['launch.effort'] },
  { flag: '--permission-mode', usedBy: `${BOOT}; ${HEADLESS}`, gates: ['launch.postures'] },
  { flag: '--setting-sources', usedBy: `${BOOT}; ${HEADLESS}` },
  {
    flag: '--plugin-dir',
    usedBy: 'companion staging, bundled skills, mods audit; headless',
    gates: ['extension:companion-mod', 'extension:bundled-skills', 'extension:mods-audit']
  },
  { flag: '--settings', usedBy: BOOT },
  { flag: '--agent', usedBy: BOOT },
  { flag: '--name', usedBy: BOOT },
  { flag: '--from-pr', usedBy: BOOT },
  { flag: '--add-dir', usedBy: BOOT },
  { flag: '--allowedTools', usedBy: BOOT },
  { flag: '--disallowedTools', usedBy: `${BOOT} (read-only posture)` },
  { flag: '--chrome', usedBy: BOOT },
  { flag: '--no-chrome', usedBy: BOOT },
  { flag: '--ide', usedBy: BOOT },
  { flag: '--verbose', usedBy: BOOT },
  { flag: '--bare', usedBy: BOOT },
  { flag: '--safe-mode', usedBy: BOOT },
  { flag: '--dangerously-skip-permissions', usedBy: BOOT },
  { flag: '--remote-control', usedBy: BOOT },
  { flag: '--version', usedBy: 'claude-cli.ts (version probe)' }
]

export const CLAUDE_DECLARED_COMMANDS: readonly DeclaredCommand[] = [
  {
    command: 'plugin',
    usedBy: 'companion host, mods audit, policy probe',
    gates: ['extension:companion-mod', 'extension:mods-audit']
  },
  {
    command: 'plugin list',
    usedBy: 'companion/host.ts, mods-audit.ts (`plugin list --json`)',
    gates: ['extension:companion-mod', 'extension:mods-audit']
  },
  {
    command: 'plugin test',
    usedBy: 'claude-policy-probe.ts',
    gates: ['extension:companion-mod']
  },
  { command: 'plugin validate', usedBy: 'mods-audit.ts', gates: ['extension:mods-audit'] }
]

/**
 * The hook events `hook-installer.ts` subscribes to. `--help` does not list hooks, so the probe
 * cannot see them; only the drift watcher checks them, against the hook list the Agent SDK of
 * the same Claude Code version declares.
 */
export const CLAUDE_DECLARED_HOOK_EVENTS: readonly DeclaredHookEvent[] = [
  { event: 'PreToolUse', usedBy: 'hook-installer.ts (tool activity)', gates: ['toolCallGate'] },
  {
    event: 'PermissionRequest',
    usedBy: 'hook-installer.ts (Approval Inbox)',
    gates: ['answersApprovals']
  },
  { event: 'Notification', usedBy: 'hook-installer.ts (permission and idle prompts)' },
  { event: 'Stop', usedBy: 'hook-installer.ts (task state)' },
  { event: 'StopFailure', usedBy: 'hook-installer.ts (task state)' },
  { event: 'UserPromptSubmit', usedBy: 'hook-installer.ts (task state)' },
  { event: 'SessionStart', usedBy: 'hook-installer.ts (task state)' },
  { event: 'SessionEnd', usedBy: 'hook-installer.ts (task state)' },
  { event: 'PreCompact', usedBy: 'hook-installer.ts (memory digest)' },
  { event: 'SubagentStart', usedBy: 'hook-installer.ts (running background agents)' },
  { event: 'SubagentStop', usedBy: 'hook-installer.ts (running background agents)' },
  { event: 'TeammateIdle', usedBy: 'hook-installer.ts (running background agents)' }
]
