/**
 * What a permission profile of Codex asks for (BUG-37). Pure.
 *
 * An Allow gives the whole profile, so reading it is all or nothing: a key, a kind of path or an access
 * this version of Harnu does not know, or two parts that disagree, and none of it is named. The shape is
 * `AdditionalPermissionProfile` of the app-server protocol, 0.180.0.
 */
import type { AskedAccess } from '../../../shared/agent-adapter'
import { isAbsolute } from 'node:path'

type Obj = Record<string, unknown>

/** The object, when it has no key but these. Null for anything else. */
function only(v: unknown, keys: readonly string[]): Obj | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  return Object.keys(v).every((k) => keys.includes(k)) ? (v as Obj) : null
}

/** What comes before a folder named by the workspace: Codex means it under every root of the turn. */
export const IN_ROOTS = ':workspace_roots/'

/** The names Codex's own terminal uses; `:root` is the whole disk. */
const SPECIAL = new Map<unknown, string>([
  ['root', '/'],
  ['minimal', ':minimal'],
  ['project_roots', ':workspace_roots'],
  ['tmpdir', ':tmpdir'],
  ['slash_tmp', '/tmp']
])

function specialPath(v: unknown): string | null {
  const special = only(v, ['kind', 'subpath'])
  const name = SPECIAL.get(special?.kind)
  if (!special || name === undefined) return null
  const subpath = special.subpath ?? null
  if (subpath === null) return name
  const within = special.kind === 'project_roots' && typeof subpath === 'string' && subpath !== ''
  return within ? `${IN_ROOTS}${subpath}` : null
}

const absolute = (v: unknown): string | null => (typeof v === 'string' && isAbsolute(v) ? v : null)

function pathOf(raw: unknown): string | null {
  const v = only(raw, ['type', 'path', 'pattern', 'value'])
  switch (v?.type) {
    case 'path':
      return only(v, ['type', 'path']) && absolute(v.path)
    case 'glob_pattern':
      return only(v, ['type', 'pattern']) && typeof v.pattern === 'string'
        ? v.pattern || null
        : null
    case 'special':
      return only(v, ['type', 'value']) && specialPath(v.value)
    default:
      return null
  }
}

type FileAccess = Extract<AskedAccess, { path: string }>
const KINDS: readonly unknown[] = ['read', 'write', 'deny'] satisfies Array<FileAccess['kind']>

function entryOf(raw: unknown): FileAccess | null {
  const entry = only(raw, ['access', 'path'])
  const path = entry && pathOf(entry.path)
  if (!path || !KINDS.includes(entry.access)) return null
  return { kind: entry.access as FileAccess['kind'], path }
}

/** A list with every item read, or null when one could not be. */
function all<T>(raw: unknown, read: (v: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null
  const items = raw.map(read)
  return items.includes(null) ? null : (items as T[])
}

/** `entries` counts. `read` and `write` are the older form: alone they count, beside it they must agree. */
function filesOf(raw: unknown): FileAccess[] | null {
  if (raw === null || raw === undefined) return []
  const files = only(raw, ['read', 'write', 'entries', 'globScanMaxDepth'])
  if (!files) return null
  if (files.globScanMaxDepth != null && !Number.isInteger(files.globScanMaxDepth)) return null
  const older: FileAccess[] = []
  for (const kind of ['read', 'write'] as const) {
    const paths = all(files[kind] ?? [], absolute)
    if (!paths) return null
    older.push(...paths.map((path) => ({ kind, path })))
  }
  if (files.entries === null || files.entries === undefined) return older
  const entries = all(files.entries, entryOf)
  const agrees = older.every((o) => entries?.some((e) => e.kind === o.kind && e.path === o.path))
  return agrees ? entries : null
}

function networkOf(raw: unknown): AskedAccess[] | null {
  if (raw === null || raw === undefined) return []
  const network = only(raw, ['enabled'])
  if (!network) return null
  if (network.enabled === true) return [{ kind: 'network' }]
  return network.enabled === false || network.enabled == null ? [] : null
}

/** Everything the profile asks for, or `unreadable`, also when it asks for nothing. */
export function askedAccess(raw: unknown): AskedAccess[] | 'unreadable' {
  const profile = only(raw, ['network', 'fileSystem'])
  const network = profile && networkOf(profile.network)
  const files = profile && filesOf(profile.fileSystem)
  if (!network || !files) return 'unreadable'
  const asked = [...network, ...files]
  return asked.length > 0 ? asked : 'unreadable'
}
