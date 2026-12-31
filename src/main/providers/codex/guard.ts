/**
 * The orchestrator guard's decision for a Codex tool call (T545 F6). Claude's guard
 * (`resources/orchestrator-guard/guard.mjs`) decides in its own script; Codex's hook
 * (`guard-hook.ts`) asks Harnu, and this answers. The rules are the same: a subagent works, the
 * orchestrator edits files only where Harnu keeps its own things, and only the edit tool is judged,
 * here `apply_patch`. Shell commands and MCP tools go on (the operator's decision, 2026-12-31).
 *
 * It says no, or nothing. It never allows: a call it has no objection to goes on as it would without
 * Harnu, through Codex's own sandbox and questions. Unlike Claude's, it fails closed (plan §5.2).
 */
import { join, resolve, sep } from 'node:path'
import { claudeProjectsRoot } from '../claude/paths'
import { LIST_DAMAGED } from './guard-hook'
import { CODEX_PROVIDER_ID } from './provider-id'

/** The folder an armed session was armed in, by its address (`codex:<id>`); null when it is not armed. */
export type ArmedFolderOf = (address: string) => Promise<string | null>

/** `guard.mjs`'s own words. */
const NO_WRITE = 'orchestrator session — delegate this write (contract: docs/harnu-orchestrator.md)'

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
  if (call.tool_name !== 'apply_patch') return null
  if (typeof call.agent_id === 'string' && call.agent_id !== '') return null
  const session = call.session_id
  if (typeof session !== 'string' || session === '') return NO_WRITE
  let folder: string | null
  let no = NO_WRITE
  try {
    folder = await armedFolderOf(`${CODEX_PROVIDER_ID}:${session}`)
  } catch {
    // This session may be armed or not, and in a folder nobody can name.
    folder = ''
    no = LIST_DAMAGED
  }
  if (folder === null) return null
  if (call.tool_target_is_remote === true) return no

  const cwd = typeof call.cwd === 'string' && call.cwd !== '' ? call.cwd : undefined
  const patch = (call.tool_input as { command?: unknown } | undefined)?.command
  const paths = typeof patch === 'string' ? patchPaths(patch) : []
  const allowed = paths.every(
    (path) =>
      path !== '' &&
      (cwd !== undefined || path.startsWith('/')) &&
      isAllowedSurface(resolve(cwd ?? '/', path), folder)
  )
  return paths.length > 0 && allowed ? null : no
}

/** The answer the hook script reads: `{}`, or one plain string it can cut out without a JSON parser. */
export function guardReply(reason: string | null): string {
  if (reason === null) return '{}'
  // eslint-disable-next-line no-control-regex
  const plain = reason.replace(/["\\\u0000-\u001f]/g, ' ').replace(/ +/g, ' ')
  return `{"deny":"${plain}"}`
}
