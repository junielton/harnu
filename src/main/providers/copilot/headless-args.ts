/**
 * Copilot CLI's argv for an `observe` automation run (T545 D6, spec §5.9). Pure: every flag here is
 * declared in `contract/contract.ts`, gating `headless`, and `tests/copilot-headless.test.ts` checks
 * both.
 *
 * The configuration is the one A4 proved exact (checks 7 and 8): `--available-tools` lists every tool
 * the model may see, built-in and MCP (`<server>-<tool>`), and an unknown name grants nothing. Under
 * that list `--yolo` only lets the listed tools run without a prompt nobody would answer; without it
 * `--yolo` would hand a tick every tool. So a plan this module cannot spell as an exact list is
 * refused, never run wider: `act`, an empty list, a system prompt Copilot has no flag for, and the
 * Claude plugin directories (Harnu's companion mod and bundled skills) all throw.
 */
import type { ModelCheck, NeutralTool, TickPlan } from '../../../shared/agent-adapter'

/** How Copilot CLI names each neutral tool (A4: `view`, `grep`, `glob`; `skill`, `web_fetch` from its tool list). */
export const COPILOT_TOOL_NAMES: Readonly<Record<NeutralTool, string>> = {
  read: 'view',
  grep: 'grep',
  glob: 'glob',
  skill: 'skill',
  'web-fetch': 'web_fetch'
}

/** An MCP tool as Copilot's `--available-tools` names it (A4 check 8: not `server(tool)`). */
export function copilotMcpToolName(server: string, verb: string): string {
  return `${server}-${verb}`
}

/**
 * Claude Code's model aliases. Copilot takes full model ids (`claude-haiku-4.5`) or `auto`; one of
 * these on a Copilot worker means the worker was written for Claude, so it is refused, never mapped.
 */
const CLAUDE_ALIASES = new Set(['haiku', 'sonnet', 'opus', 'opusplan', 'default', 'fable'])

/** A model id: lower case, digits, dots, dashes and colons, never a leading dash. */
const MODEL_ID = /^[a-z0-9][a-z0-9.:-]{0,63}$/

export function validateCopilotModel(model: string): ModelCheck {
  if (CLAUDE_ALIASES.has(model)) {
    return {
      ok: false,
      reason: `"${model}" is a Claude Code model alias. Copilot CLI takes a model id such as claude-haiku-4.5, or auto.`
    }
  }
  if (!MODEL_ID.test(model)) {
    return {
      ok: false,
      reason: `"${model}" is not a model id Copilot CLI takes. Use an id such as claude-haiku-4.5, or auto.`
    }
  }
  return { ok: true }
}

export function copilotTickArgs(plan: TickPlan): string[] {
  if (plan.mode !== 'observe') {
    throw new Error('Copilot CLI runs observe workers only: act workers stay on Claude Code')
  }
  if (plan.tools.length === 0) {
    throw new Error('A Copilot CLI tick needs an exact tool allowlist, and this one is empty')
  }
  if (plan.systemPrompt !== undefined) {
    throw new Error('Copilot CLI has no flag for a system prompt')
  }
  if (plan.companionPluginDir !== undefined || plan.skillsPluginDir !== undefined) {
    throw new Error("Copilot CLI ticks load no Harnu plugin: Harnu's plugins are Claude Code's")
  }
  const tools = plan.tools.map((t) => COPILOT_TOOL_NAMES[t])
  if (plan.mcp) {
    for (const verb of plan.mcp.allowVerbs) tools.push(copilotMcpToolName(plan.mcp.server, verb))
  }
  // `plan.hookSettingsJson` is Claude Code's settings format; a Copilot tick runs without Harnu's
  // hooks (D-7: its hook plugin would route the tick's approvals to the Inbox).
  // Copilot CLI has no flag to add to its system prompt, so an appended instruction (Automations P4's
  // `result:` line) closes the prompt instead: the run still ends with the line Harnu reads.
  const prompt = plan.appendSystemPrompt
    ? `${plan.prompt}\n\n${plan.appendSystemPrompt}`
    : plan.prompt
  return [
    // One argument, so a prompt that starts with a dash is never read as a flag.
    `--prompt=${prompt}`,
    '--model',
    plan.model,
    // No `--reasoning-effort`: Copilot CLI refuses to start when the model takes none (live 1.0.124,
    // "does not support reasoning effort configuration"), and a worker always carries an effort
    // (Claude's form default). A Copilot tick runs at its model's own effort.
    '--output-format',
    'json',
    '--no-ask-user',
    '--no-auto-update',
    '--disable-builtin-mcps',
    ...(plan.mcp ? ['--additional-mcp-config', `@${plan.mcp.configPath}`] : []),
    '--yolo',
    '--available-tools',
    tools.join(',')
  ]
}
