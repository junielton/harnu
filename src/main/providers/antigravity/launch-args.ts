/**
 * The Antigravity CLI's argv for an interactive session (T545 E3). Pure: every flag here is declared
 * in `contract/contract.ts`, and `tests/antigravity-contract.test.ts` checks that it stays so.
 *
 * `agy` names a new conversation itself (ADR-0028 §2, the returned-id path): a new launch takes no
 * id, and its row binds when the first hook posts the conversation id (E1). A resume names the id
 * with `--conversation=<id>` (E0, P-9). Every value flag is one `--flag=value` argument, so a value
 * starting with a dash (a prompt, a model) is never read as a flag.
 *
 * E3 declares no MCP registration, message tool or tool policy, so a request for one is refused here
 * rather than silently dropped. Harnu's instructions (T545 E8) are taken and never reach argv: the
 * bridge's reply to the first `SessionStart` delivers them. The same holds for a prompt on a resume:
 * whether `--prompt-interactive` beside `--conversation` reaches the resumed conversation is
 * unverified (the vendor changelog states it for `--remote-agent` only, 1.5.9), so it is refused
 * until E4's live check shows it works.
 */
import type { LaunchRequest, Posture } from '../../../shared/agent-adapter'
import { buildCatalogArgs, stripReserved } from '../../../shared/client-settings'
import {
  ANTIGRAVITY_LAUNCH_CATALOG,
  ANTIGRAVITY_USER_BOOL_FLAGS,
  ANTIGRAVITY_USER_VALUE_FLAGS,
  ANTIGRAVITY_VALUE_SHORT_FLAGS
} from './launch-catalog'

export type AntigravitySessionStart = { kind: 'new' } | { kind: 'resume'; nativeId: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The postures Harnu can start `agy` under (1.5.30 help): `--mode` takes accept-edits, auto and
 * plan; bypass is `--dangerously-skip-permissions`. `agy` has no mode for "ask before each tool
 * call", so `ask` is a session-only `--settings` object (T545 E7-1), probed signed out on 1.6.1
 * (docs/studies/T545-E7-antigravity-settings-probe.md).
 */
export const ANTIGRAVITY_POSTURES: readonly Posture[] = [
  'ask',
  'accept-edits',
  'auto',
  'plan',
  'bypass'
]

/** The Ask posture's settings: the default agent mode, with every tool call reviewed (E7-1). */
export const ANTIGRAVITY_ASK_SETTINGS = '{"agentMode":"","toolPermission":"request-review"}'

/** The flag each posture is set by: the probe drops a posture whose flag the CLI no longer lists. */
export const ANTIGRAVITY_POSTURE_FLAG: Partial<Record<Posture, string>> = {
  ask: '--settings',
  'accept-edits': '--mode',
  auto: '--mode',
  plan: '--mode',
  bypass: '--dangerously-skip-permissions'
}

const POSTURE_FLAGS: Partial<Record<Posture, string>> = {
  ask: `--settings=${ANTIGRAVITY_ASK_SETTINGS}`,
  'accept-edits': '--mode=accept-edits',
  auto: '--mode=auto',
  plan: '--mode=plan',
  bypass: '--dangerously-skip-permissions'
}

/** The levels `--effort` lists (1.5.30 help). */
export const ANTIGRAVITY_EFFORTS: readonly string[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

/**
 * The longest first prompt Harnu puts on `agy`'s command line: the same budget as Copilot's
 * (`COPILOT_PROMPT_ARGV_MAX_CHARS`) and `create_session`'s `CLIENT_PROMPT_MAX_CHARS`. There is no
 * file form for `--prompt-interactive`, so a longer one is refused rather than cut.
 */
export const ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS = 24_000

/** Throws unless `id` is a conversation id (a UUID, E0 fixtures): it lands in argv. */
export function assertAntigravityConversationId(id: string): void {
  if (!UUID_RE.test(id)) throw new Error(`"${id}" is not a conversation id Antigravity CLI accepts`)
}

/**
 * `a` in the one form the guards below know. `agy`'s parser is Go's, which reads one dash and two
 * alike: `-model=x` is `--model=x` (probed on 1.6.1, plan P-12) and `--p` is `-p` (1.6.2). So a long
 * name gets two dashes and a short flag Harnu owns gets one. Any other single letter is no flag of
 * `agy`'s and stays as it is: as `-z=p` it would read as a cluster that holds `-p`.
 */
export function canonicalFlag(a: string): string {
  if (/^--[A-Za-z](=.*)?$/.test(a)) {
    return ANTIGRAVITY_LAUNCH_CATALOG.reservedFlags.includes(a.slice(1, 3)) ? a.slice(1) : a
  }
  return /^-[A-Za-z][A-Za-z0-9-]+(=.*)?$/.test(a) ? `-${a}` : a
}

/**
 * The extra arguments without the flags Harnu owns, in every form `agy` reads them. They are judged
 * in their {@link canonicalFlag} form; a kept one is passed exactly as written, so a value that
 * happens to start with one dash is not rewritten.
 */
function userArgs(extra: readonly string[]): string[] {
  const long = extra.map(canonicalFlag)
  const kept = stripReserved(
    long,
    ANTIGRAVITY_LAUNCH_CATALOG.reservedFlags,
    ANTIGRAVITY_VALUE_SHORT_FLAGS
  )
  let i = 0
  return kept.map((arg) => {
    while (long[i] !== arg) i++
    return extra[i++]
  })
}

/**
 * Refuse extra arguments that cost the first prompt, which goes after them (probed signed out on
 * 1.6.1): `agy` takes nothing after a word no flag takes, `-`, `--` or an empty argument, and a
 * value flag left last takes `--prompt-interactive=…` as its value. The word after a flag Harnu
 * does not know may be its value, so it is left to `agy`, which rejects an unknown flag itself.
 */
function assertPromptSurvives(args: readonly string[]): void {
  const long = args.map(canonicalFlag)
  const refuse = (why: string): never => {
    throw new Error(`EXTRA_ARGS_UNSUPPORTED: ${why}`)
  }
  for (let i = 0; i < long.length; i++) {
    const arg = long[i]
    if (!arg.startsWith('-') || arg === '-' || arg === '--') {
      refuse(
        `Antigravity CLI takes nothing after "${args[i]}" in Extra arguments. Remove it, or write a value as --flag=value.`
      )
    }
    if (ANTIGRAVITY_USER_VALUE_FLAGS.includes(arg)) {
      if (i === long.length - 1) {
        refuse(`"${args[i]}" in Extra arguments needs a value. Write it as ${args[i]}=value.`)
      }
      i++
    } else if (!arg.includes('=') && !ANTIGRAVITY_USER_BOOL_FLAGS.includes(arg)) {
      // A flag Harnu does not know: its value, when the next word is not a flag.
      if (long[i + 1] !== undefined && !long[i + 1].startsWith('-')) i++
    }
  }
}

export function antigravityLaunchArgs(
  start: AntigravitySessionStart,
  req: LaunchRequest,
  /** `standalone`: pass `--no-server`, only when the installed help lists it (plan E6-2). */
  opts: { standalone: boolean } = { standalone: false }
): string[] {
  if (req.mcp !== undefined) {
    throw new Error('Antigravity CLI sessions cannot register an MCP server yet')
  }
  if (req.messageTool !== undefined) {
    throw new Error('Antigravity CLI sessions cannot receive messages yet')
  }
  if (req.toolPolicy !== undefined) {
    throw new Error('Antigravity CLI sessions cannot start under a tool policy yet')
  }
  if (start.kind === 'new' && req.nativeId !== undefined) {
    throw new Error('Antigravity CLI names its own conversations: a new session takes no id')
  }
  if (start.kind === 'resume') {
    assertAntigravityConversationId(start.nativeId)
    if (req.prompt !== undefined) {
      throw new Error(
        'RESUME_PROMPT_UNSUPPORTED: Antigravity CLI cannot send a prompt into a resumed conversation yet. Resume without a prompt, then type it in the session.'
      )
    }
  }
  const posture = req.posture ? POSTURE_FLAGS[req.posture] : undefined
  if (req.posture && !posture) throw new Error(`Antigravity CLI has no "${req.posture}" posture`)
  if (req.effort && !ANTIGRAVITY_EFFORTS.includes(req.effort)) {
    throw new Error(`Antigravity CLI has no "${req.effort}" effort`)
  }
  if (req.prompt !== undefined && req.prompt.length > ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS) {
    throw new Error(
      `PROMPT_TOO_LARGE: an Antigravity CLI first prompt is at most ${ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS} characters (this one is ${req.prompt.length}). Send a shorter prompt, or put the details in a file and point the prompt at it.`
    )
  }

  const args: string[] = []
  if (opts.standalone) args.push('--no-server')
  if (start.kind === 'resume') args.push(`--conversation=${start.nativeId}`)
  if (req.model) args.push(`--model=${req.model}`)
  if (req.effort) args.push(`--effort=${req.effort}`)
  if (posture) args.push(posture)
  args.push(...buildCatalogArgs(ANTIGRAVITY_LAUNCH_CATALOG, req.options ?? {}))
  // Extra arguments never carry a flag Harnu owns (T545 D5, D-5).
  const extra = userArgs(req.extraArgs ?? [])
  assertPromptSurvives(extra)
  args.push(...extra)
  if (start.kind === 'new' && req.prompt) args.push(`--prompt-interactive=${req.prompt}`)
  return args
}
