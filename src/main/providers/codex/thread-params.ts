/**
 * What Harnu asks of Codex when it starts or resumes a thread (T545 F5). Who answers its requests is
 * always sent, {@link ASKED}. Of the rest, only what the operator chose: a field left out keeps the
 * value of Codex's own `config.toml`. Harnu's instructions leave Codex's base text alone
 * (`baseInstructions`), but `developerInstructions` takes the place of the operator's own
 * `developer_instructions`, so those go in it too: {@link besideOwn}.
 */
import { basename } from 'node:path'
import type { LaunchRequest, Posture } from '../../../shared/agent-adapter'
import { autoConfig, autoStart, OWN_FOLDER_ONLY, type AutoMode } from './auto-mode'
import type { CodexHookGroup } from './guard-hook'
import { MCP_TOKEN_ENV } from './server-spec'

interface CodexPosture {
  approvalPolicy: 'on-request' | 'never'
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
}

/**
 * How Codex spells each posture it has. In `read-only` a plain write fails in the sandbox and nobody
 * is asked; `on-request` (the operator's choice) has Codex ask before it runs a command outside it.
 */
const POSTURES: Partial<Record<Posture, CodexPosture>> = {
  ask: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  'read-only': { approvalPolicy: 'on-request', sandbox: 'read-only' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' }
}

/**
 * Codex's requests go to the operator, not to a model that answers in their place, except in a session an
 * agent started (`auto-mode.ts`). Left out, Codex takes `approvals_reviewer` of the operator's or a trusted
 * project's config, what the conversation was saved with, or, for an OpenAI account that asks in a writable
 * sandbox, a model.
 */
export const ASKED = { approvalsReviewer: 'user' } as const

/**
 * Who answers a thread's requests, as an answer of Codex says it. `unsaid` when it does not. A thread
 * that never asks has nobody answer in the operator's place.
 */
export function whoAnswers(answer: unknown): 'operator' | 'model' | 'unsaid' {
  const { approvalPolicy, approvalsReviewer } = (answer ?? {}) as Record<string, unknown>
  if (approvalPolicy === 'never' || approvalsReviewer === ASKED.approvalsReviewer) return 'operator'
  return typeof approvalsReviewer === 'string' ? 'model' : 'unsaid'
}

/**
 * What a conversation started in the terminal gets of its session. A read-only session stays read-only.
 * The others keep the sandbox of Codex's config, as in any terminal. It names no folder: Codex saves one
 * as trusted when a thread that can write starts in it.
 */
export const settingsOfNew = (posture: Posture | undefined): Record<string, unknown> =>
  posture === 'read-only'
    ? { ...ASKED, approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } }
    : ASKED

/**
 * Whether a thread opened again has the config's full access in place of the `workspace-write` it had:
 * Codex never uses a saved one (T545 F8), but it does keep the approval policy. The operator's own
 * choice of full access in the terminal comes with `never`.
 */
export const lostSandbox = (answer: { sandbox?: unknown; approvalPolicy?: unknown }): boolean =>
  (answer.sandbox as { type?: unknown } | null | undefined)?.type === 'dangerFullAccess' &&
  answer.approvalPolicy !== 'never'

/**
 * What a conversation gets that Codex could not describe: who answers its requests, and the sandbox of a
 * read-only session. Not when it asks: that could let one ask for more that never asked.
 */
export const settingsOfUnread = (posture: Posture | undefined): Record<string, unknown> => {
  const { approvalPolicy: _, ...settings } = settingsOfNew(posture)
  return settings
}

/** {@link settingsOfNew} where the sandbox it names would lose what a profile hides: nothing runs then. */
export const shutSettings = (settings: Record<string, unknown>): Record<string, unknown> => {
  const { sandboxPolicy: _, ...rest } = settings
  return { ...rest, environments: [] }
}

/** Whether a thread can write, as an answer of Codex says it. One that does not say it is no promise. */
export const canWrite = (answer: unknown): boolean =>
  ((answer ?? {}) as { sandbox?: { type?: unknown } | null }).sandbox?.type !== 'readOnly'

function postureParams(posture: Posture): CodexPosture {
  const params = Object.hasOwn(POSTURES, posture) ? POSTURES[posture] : undefined
  if (!params) throw new Error(`Codex CLI has no "${posture}" posture`)
  return params
}

/** What the config says for a session in this folder, and which of its layers Codex left out. */
export const configReadParams = (req: LaunchRequest): Record<string, unknown> => ({
  cwd: req.cwd,
  includeLayers: true
})

interface ConfigLayer {
  config?: { developer_instructions?: unknown; mcp_servers?: unknown } | null
  disabledReason?: unknown
}

/**
 * Harnu's instructions after the operator's own, from the answer to `config/read`. Undefined when
 * nobody can say what the operator's are: then Harnu's are not sent, so theirs stay as they are.
 *
 * Codex leaves out the config of a project it does not trust yet, and may trust it when the session
 * starts. If that config has instructions, which ones will count is not known before.
 */
export function besideOwn(answer: unknown, instructions: string): string | undefined {
  const { config, layers } = (answer ?? {}) as { config?: unknown; layers?: unknown }
  if (typeof config !== 'object' || config === null || !Array.isArray(layers)) return undefined
  const mayChange = (layer: ConfigLayer | null): boolean =>
    typeof layer !== 'object' ||
    layer === null ||
    (layer.disabledReason != null && layer.config?.developer_instructions != null)
  if (layers.some(mayChange)) return undefined
  const own = (config as { developer_instructions?: unknown }).developer_instructions ?? ''
  if (typeof own !== 'string') return undefined
  return own.trim() ? `${own}\n\n${instructions}` : instructions
}

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Whether the operator has no MCP server of their own under Harnu's name, from the answer to
 * `config/read`. One with a URL would be replaced without a word, and one with a command makes Codex
 * refuse the session. False too when nobody can say: a layer Codex left out counts, since it may be
 * switched on when the session starts.
 */
export function nameIsFree(answer: unknown, name: string): boolean {
  const { config, layers } = (answer ?? {}) as { config?: unknown; layers?: unknown }
  if (!isTable(config) || !Array.isArray(layers) || !layers.every(isTable)) return false
  return [config, ...layers.map((l) => (l as ConfigLayer).config ?? {})].every((c) => {
    const servers = (c as { mcp_servers?: unknown }).mcp_servers ?? {}
    return isTable(servers) && !Object.hasOwn(servers, name)
  })
}

/**
 * What a thread is opened with: `registerMcp` is false when the operator's own server has the name, and
 * `guard` is Harnu's hook (T545 F6), which runs beside the operator's own. With `auto` a model answers its
 * requests (T545 stp-11), and no posture counts. `ownFolderOnly`: a new thread that works in its folder and
 * without the network, whatever the config adds to that. `held`: the operator's permission profile hides
 * files, so the thread is held to that profile and no sandbox is named (`read-limit.ts`).
 */
export type ThreadRequest = LaunchRequest & {
  registerMcp?: boolean
  guard?: CodexHookGroup[]
  auto?: AutoMode
  ownFolderOnly?: boolean
  held?: {
    /** The keys of `config.toml` that hold it. */
    config: Record<string, unknown>
    /** The profile to put it in, when it may have been opened in another. */
    select?: string
  }
}

/** Keys of `config.toml` for this thread alone; each one leaves its neighbours in the table alone. */
function threadConfig(req: ThreadRequest): Record<string, unknown> {
  return {
    // The stable protocol has no effort field.
    ...(req.effort ? { model_reasoning_effort: req.effort } : {}),
    ...(req.mcp && req.registerMcp
      ? {
          [`mcp_servers.${req.mcp.name}`]: {
            url: req.mcp.url,
            bearer_token_env_var: MCP_TOKEN_ENV
          }
        }
      : {}),
    // The commands Codex runs inherit the server's environment, and the token is in it either way.
    ...(req.mcp ? { [`shell_environment_policy.set.${MCP_TOKEN_ENV}`]: '' } : {}),
    ...(req.guard ? { 'hooks.PreToolUse': req.guard } : {}),
    ...(req.auto ? autoConfig(req.auto) : {}),
    ...(req.held?.config ?? (req.auto || req.ownFolderOnly ? OWN_FOLDER_ONLY : {}))
  }
}

/** Who is asked, and when, and what the thread may do. */
function permissionParams(req: ThreadRequest): Record<string, unknown> {
  const params: Record<string, unknown> = req.auto
    ? autoStart(req.auto)
    : req.posture
      ? { ...postureParams(req.posture) }
      : {}
  if (!req.held) return params
  const { sandbox: _, ...rest } = params
  return { ...rest, ...(req.held.select === undefined ? {} : { permissions: req.held.select }) }
}

export function threadStartParams(req: ThreadRequest): Record<string, unknown> {
  const config = threadConfig(req)
  return {
    cwd: req.cwd,
    ...ASKED,
    ...permissionParams(req),
    ...(req.model ? { model: req.model } : {}),
    ...(Object.keys(config).length ? { config } : {}),
    ...(req.instructions ? { developerInstructions: req.instructions } : {})
  }
}

/** `excludeTurns`: Harnu reads no history, and Codex marks sending the whole of it as deprecated. */
export function threadResumeParams(
  req: ThreadRequest & { nativeId: string }
): Record<string, unknown> {
  return { threadId: req.nativeId, excludeTurns: true, ...threadStartParams(req) }
}

/** The copy has its source's turns and name; the settings are this launch's. */
export function threadForkParams(
  req: ThreadRequest & { fromNativeId: string }
): Record<string, unknown> {
  return { threadId: req.fromNativeId, excludeTurns: true, ...threadStartParams(req) }
}

const NAME_MAX = 60

/**
 * The thread's first name: the first prompt line that says something, else the folder's name. A
 * thread Harnu starts opens in the terminal only once it has one (F1 S1).
 */
export function threadName(req: LaunchRequest): string {
  const line = (req.prompt ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (line) return Array.from(line).slice(0, NAME_MAX).join('')
  return basename(req.cwd) || req.cwd
}
