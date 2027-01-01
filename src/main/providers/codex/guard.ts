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
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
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

/** What Codex trims from a line: Unicode's white space, which is not quite what `trim()` takes. */
const SPACE = /[\t-\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/
const HEADER = /^\*\*\* (Add File|Delete File|Update File|Move to): (.*)$/s

/**
 * Every file a patch names, read as Codex 0.180.0 reads it (`apply-patch/src/streaming_parser.rs`; the
 * pin `patch-headers`). Only a line feed ends a line. Space around a header is trimmed, but while a file
 * is updated only after it: a line that starts with a space is that file's text there, also when it
 * quotes a header. The rest of a header is the path as it stands, any space before it included.
 */
function patchPaths(patch: string): string[] {
  const paths: string[] = []
  let updating = false
  for (const line of patch.split('\n')) {
    let from = 0
    let to = line.length
    if (!updating) while (from < to && SPACE.test(line[from])) from++
    if (!line.startsWith('*** ', from)) continue
    while (to > from && SPACE.test(line[to - 1])) to--
    const header = HEADER.exec(line.slice(from, to))
    if (!header) continue
    paths.push(header[2])
    if (header[1] !== 'Move to') updating = header[1] === 'Update File'
  }
  return paths
}

/** Whether the patch names at least one file, and every one is where this session may edit. */
function namesOnlyAllowed(call: Record<string, unknown>, folder: string): boolean {
  const cwd = typeof call.cwd === 'string' && call.cwd !== '' ? call.cwd : undefined
  const patch = (call.tool_input as { command?: unknown } | undefined)?.command
  const paths = typeof patch === 'string' ? patchPaths(patch) : []
  const allowed = paths.every(
    (path) =>
      path !== '' &&
      (cwd !== undefined || path.startsWith('/')) &&
      isAllowedSurface(resolve(cwd ?? '/', path), folder)
  )
  return paths.length > 0 && allowed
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

  // A patch can hold megabytes.
  const may = withOwner(adapterOwner(CODEX_PROVIDER_ID, 'hook:preToolUse'), 'job', () =>
    namesOnlyAllowed(call, folder)
  )
  return may ? null : no
}

/** The answer the hook script reads: `{}`, or one plain string it can cut out without a JSON parser. */
export function guardReply(reason: string | null): string {
  if (reason === null) return '{}'
  // eslint-disable-next-line no-control-regex
  const plain = reason.replace(/["\\\u0000-\u001f]/g, ' ').replace(/ +/g, ' ')
  return `{"deny":"${plain}"}`
}
