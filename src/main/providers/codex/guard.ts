/**
 * The orchestrator guard's decision for a Codex tool call (T545 F6). Claude's guard
 * (`resources/orchestrator-guard/guard.mjs`) decides in its own script; Codex's hook
 * (`guard-hook.ts`) asks Harnu, and this answers. The rules are the same: a subagent works, and the
 * orchestrator writes only where Harnu keeps its own things. Claude's guard sees only the edit tools.
 * Codex's hook sees every call, so the shell and other MCP servers are held to the rule too.
 *
 * It says no, or nothing. It never allows: a call it has no objection to goes on as it would without
 * Harnu, through Codex's own sandbox and questions. Unlike Claude's, it fails closed (plan §5.2).
 */
import { join, resolve, sep } from 'node:path'
import { claudeProjectsRoot } from '../claude/paths'
import { CODEX_PROVIDER_ID } from './provider-id'
import { onlyReads } from './read-only-shell'

/** The folder an armed session was armed in, by its address (`codex:<id>`); null when it is not armed. */
export type ArmedFolderOf = (address: string) => Promise<string | null>

const CONTRACT = '(contract: docs/harnu-orchestrator.md)'
const NO_WRITE = `orchestrator session — delegate this write ${CONTRACT}`
const NO_COMMAND = `orchestrator session — delegate this command, Harnu does not know it as one that only reads ${CONTRACT}`
const NO_CALL = `orchestrator session — delegate this call, Harnu does not know it as one that only reads ${CONTRACT}`

/** Harnu's data folder in a repo, and its name before the rename (`guard.mjs` has them too). */
const DATA_DIRS = ['.harnu', '.capy']

const within = (path: string, dir: string): boolean =>
  path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** `guard.mjs`'s rule of the same name, which a test holds it to. */
export function isAllowedSurface(path: string, folder: string): boolean {
  if (folder && DATA_DIRS.some((name) => within(path, join(resolve(folder), name)))) return true
  if (/^\/tmp\/claude-[^/]*(\/|$)/.test(path)) return true
  const projects = claudeProjectsRoot()
  return (
    within(path, projects) && path.slice(projects.length).split(sep).filter(Boolean)[1] === 'memory'
  )
}

/** Tools that read, plan or hand work to a subagent, with the namespace Codex puts before some. */
const HARMLESS = new RegExp(
  `^(multi_agent_v\\d+)?(${[
    'view_image',
    'update_plan',
    'request_user_input',
    'web_search',
    'tool_search',
    'spawn_agent',
    'send_input',
    'wait',
    'wait_agent',
    'close_agent',
    'resume_agent',
    'list_agents',
    'list_agent_models',
    'get_goal',
    'create_goal',
    'update_goal',
    'list_mcp_resources',
    'list_mcp_resource_templates',
    'read_mcp_resource'
  ].join('|')})$`
)
/** Harnu's own MCP server, and its name before the rename. */
const HARNU_VERB = /^mcp__(harnu|capy)__./

/** Every file a patch names, as Codex reads its headers: space around a line does not matter. */
function patchPaths(patch: string): string[] {
  return [...patch.matchAll(/^\s*\*\*\* (?:(?:Add|Update|Delete) File|Move to):(.*)$/gm)].map((m) =>
    m[1].trim()
  )
}

/** Why this call is denied, or null when Harnu has no objection. */
export async function guardVerdict(
  call: Record<string, unknown>,
  armedFolderOf: ArmedFolderOf
): Promise<string | null> {
  if (typeof call.agent_id === 'string' && call.agent_id !== '') return null
  const session = call.session_id
  if (typeof session !== 'string' || session === '') return NO_CALL
  const folder = await armedFolderOf(`${CODEX_PROVIDER_ID}:${session}`)
  if (folder === null) return null

  const cwd = typeof call.cwd === 'string' && call.cwd !== '' ? call.cwd : undefined
  const tool = typeof call.tool_name === 'string' ? call.tool_name : ''
  const input = (call.tool_input ?? {}) as { command?: unknown }
  const text = typeof input.command === 'string' ? input.command : ''
  const mayWrite = (path: string): boolean => isAllowedSurface(path, folder)

  if (tool === 'Bash') return onlyReads(text, { cwd, mayWrite }) ? null : NO_COMMAND
  if (tool === 'apply_patch') {
    if (call.tool_target_is_remote === true) return NO_WRITE
    const paths = patchPaths(text)
    const placed = paths.every(
      (p) =>
        p !== '' && (cwd !== undefined || p.startsWith('/')) && mayWrite(resolve(cwd ?? '/', p))
    )
    return paths.length > 0 && placed ? null : NO_WRITE
  }
  return HARMLESS.test(tool) || HARNU_VERB.test(tool) ? null : NO_CALL
}

/** The answer the hook script reads: `{}`, or one plain string it can cut out without a JSON parser. */
export function guardReply(reason: string | null): string {
  if (reason === null) return '{}'
  // eslint-disable-next-line no-control-regex
  const plain = reason.replace(/["\\\u0000-\u001f]/g, ' ').replace(/ +/g, ' ')
  return `{"deny":"${plain}"}`
}
