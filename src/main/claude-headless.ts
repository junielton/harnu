/**
 * The one place that builds the argument list for Harnu's own headless `claude -p` runs (T545 B5).
 *
 * Six callers start a one-shot `claude -p`: the Scheduler tick (`scheduler-core.ts#tickArgv`), the
 * cleanup advisor (`gc/opinion-core.ts#opinionArgv`, which narrows `tickArgv`), the Your move judge
 * (`your-move/gate.ts#buildJudgeArgs`), the auto-namer (`haiku-autoname.ts#buildHaikuArgs`), the
 * `/usage` poll (`usage.ts`) and the usage chat (`usage-history.ts`). Each used to spell the CLI's
 * flags itself; now each describes its run and this module writes the flags. It becomes the Claude
 * adapter's `runHeadless` in T545 Track C.
 *
 * Argv only: it never spawns. The caller hands the result to the spawn runner (`spawn-runner.ts`),
 * which owns every child process. Pure, so every command line is a plain assertion in
 * `tests/headless-argv-characterization.test.ts`.
 *
 * The layout is fixed, `-p [prompt] --model <m> [--effort <e>] <flags…> [-- <prompt>]`, and the
 * caller orders its own flags: the callers' existing command lines differ in flag order, and this
 * move keeps every one of them byte for byte.
 */

/** Where the prompt goes. */
export type HeadlessPrompt =
  /** Right after `-p`, as its positional value. Only for prompts Harnu writes itself. */
  | { at: 'print'; text: string }
  /**
   * Last, after a `--` end-of-options separator. For free text an operator can edit: without the
   * `--`, a prompt that equals a real flag is parsed as that flag.
   */
  | { at: 'end'; text: string }
  /** Not in argv: the caller writes it to the child's stdin (`claude -p` reads it from there). */
  | { at: 'stdin' }

export interface HeadlessSpec {
  model: string
  /** `--effort`; omitted when undefined. */
  effort?: string
  prompt: HeadlessPrompt
  /** Every other option, in the order given. Build them with {@link headlessFlag}. */
  flags?: readonly string[]
}

/** The CLI's flag spellings, for callers that look a flag up in an argv this module built. */
export const CLAUDE_HEADLESS_FLAG = {
  print: '-p',
  model: '--model',
  effort: '--effort',
  pluginDir: '--plugin-dir',
  strictMcpConfig: '--strict-mcp-config',
  mcpConfig: '--mcp-config',
  settingSources: '--setting-sources',
  noSessionPersistence: '--no-session-persistence',
  outputFormat: '--output-format',
  disableSlashCommands: '--disable-slash-commands',
  tools: '--tools',
  allowedTools: '--allowedTools',
  disallowedTools: '--disallowedTools',
  permissionMode: '--permission-mode',
  systemPrompt: '--system-prompt',
  systemPromptFile: '--system-prompt-file',
  appendSystemPrompt: '--append-system-prompt',
  endOfOptions: '--'
} as const

const F = CLAUDE_HEADLESS_FLAG

/** One option each, as the argv tokens it takes. Spread them into {@link HeadlessSpec.flags}. */
export const headlessFlag = {
  pluginDir: (dir: string): string[] => [F.pluginDir, dir],
  /** Ignore every MCP server not passed with {@link headlessFlag.mcpConfig}. */
  strictMcpConfig: (): string[] => [F.strictMcpConfig],
  mcpConfig: (path: string): string[] => [F.mcpConfig, path],
  /** `''` loads no settings file at all. */
  settingSources: (sources: string): string[] => [F.settingSources, sources],
  noSessionPersistence: (): string[] => [F.noSessionPersistence],
  outputFormat: (format: 'json'): string[] => [F.outputFormat, format],
  disableSlashCommands: (): string[] => [F.disableSlashCommands],
  /** The built-in tools the CLI loads at all: an allowlist. An empty list loads none. */
  tools: (names: readonly string[]): string[] => [F.tools, names.join(',')],
  /** Rules that auto-approve a call to a loaded tool. */
  allowedTools: (rules: readonly string[]): string[] => [F.allowedTools, rules.join(',')],
  /** Rules that refuse a call, whatever any allow rule says. */
  disallowedTools: (rules: readonly string[]): string[] => [F.disallowedTools, rules.join(',')],
  permissionMode: (mode: 'bypassPermissions'): string[] => [F.permissionMode, mode],
  /** Replaces the CLI's system prompt. */
  systemPrompt: (text: string): string[] => [F.systemPrompt, text],
  /** Replaces the CLI's system prompt with a file's content. */
  systemPromptFile: (path: string): string[] => [F.systemPromptFile, path],
  /** Adds to the CLI's system prompt. */
  appendSystemPrompt: (text: string): string[] => [F.appendSystemPrompt, text]
}

/** The argv of one headless run, without the binary. */
export function headlessArgv(spec: HeadlessSpec): string[] {
  const argv: string[] = [F.print]
  if (spec.prompt.at === 'print') argv.push(spec.prompt.text)
  argv.push(F.model, spec.model)
  if (spec.effort !== undefined) argv.push(F.effort, spec.effort)
  if (spec.flags) argv.push(...spec.flags)
  if (spec.prompt.at === 'end') argv.push(F.endOfOptions, spec.prompt.text)
  return argv
}
