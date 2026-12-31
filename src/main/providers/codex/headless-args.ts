/**
 * Codex CLI's argv for a headless run (T545 F9). Pure: every flag here is declared in
 * `contract/contract.ts`, gating `headless`. **Nothing in Harnu starts one yet**; this completes the
 * adapter seam.
 *
 * The run is read-only, and the sandbox alone does not make it so: an `allow` rule of the operator
 * (`$CODEX_HOME/rules`) runs its command outside the sandbox, and an automatic reviewer can approve
 * one, both without a question. So the rules are not loaded and only the operator reviews. With
 * nobody there to answer, a request then fails. The sandbox holds the commands Codex runs, not the
 * operator's own MCP servers.
 *
 * An automation is refused in both modes (plan D-9): Codex has no exact tool allowlist for `observe`,
 * and `act` stays on the default client. The client rule refuses it long before this
 * (`scheduler-core.ts#workerClientRefusal`); this is the last door.
 */
import type { HeadlessRequest, ModelCheck } from '../../../shared/agent-adapter'

/** Claude Code's model aliases: one of these was written for Claude, so it is refused, never mapped. */
const CLAUDE_ALIASES = new Set(['haiku', 'sonnet', 'opus', 'opusplan', 'default', 'fable'])

/** One word, never a flag. A provider of the operator's own may use capitals, `/` or `:`. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/

/** The model is free text (plan D-10): Codex says itself when it does not know one. */
export function validateCodexModel(model: string): ModelCheck {
  if (CLAUDE_ALIASES.has(model)) {
    return {
      ok: false,
      reason: `"${model}" is a Claude Code model alias. Codex CLI takes a model id such as gpt-5.6-sol.`
    }
  }
  if (!MODEL_ID.test(model)) {
    return {
      ok: false,
      reason: `"${model}" is not a model id Codex CLI takes. Use an id such as gpt-5.6-sol.`
    }
  }
  return { ok: true }
}

export function codexHeadlessArgs(req: HeadlessRequest): string[] {
  if (req.tick) {
    throw new Error(
      'Codex CLI runs no automation: its sandbox is not an exact list of read-only tools, and act automations run on the default client'
    )
  }
  if (req.flags?.length) {
    throw new Error('A headless Codex run takes no extra flags: one could let it write')
  }
  const model = validateCodexModel(req.model)
  if (!model.ok) throw new Error(`Codex CLI cannot run this model: ${model.reason}`)
  return [
    'exec',
    '--json',
    '--ephemeral',
    '--sandbox',
    'read-only',
    '--ignore-rules',
    '--approvals-reviewer',
    'user',
    // Codex asks for a git folder or a trusted one. Never `--trust`: that saves the folder as trusted.
    '--skip-git-repo-check',
    '--model',
    req.model,
    ...(req.effort ? ['--effort', req.effort] : []),
    '--',
    req.prompt.at === 'stdin' ? '-' : req.prompt.text
  ]
}
