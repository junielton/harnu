/**
 * A permission profile of the operator's that hides files from Codex (BUG-55). A `sandbox` in a request
 * takes the place of the profile, and with it goes what the profile hides. So where there is such a
 * profile Harnu names no sandbox: it sends the operator's own profile, by its own name and for this
 * thread alone, with every write that Harnu does not allow turned into a read, and without the network.
 * It never adds a right the profile does not give.
 *
 * Codex picks the profile as `permission_config.rs` of 0.180.0 does: of the layers of its config the
 * highest one that names a `sandbox_mode` or `default_permissions` counts. A company's own settings are
 * Codex's to hold.
 */
import { realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { wasDropped } from './rpc-client'

type Table = Record<string, unknown>
const isTable = (v: unknown): v is Table => typeof v === 'object' && v !== null && !Array.isArray(v)

type Access = 'read' | 'write' | 'deny'
/** A path of the profile, or one below it, and what may be done there. */
type Files = Record<string, Access | Record<string, Access>>

/**
 * Where a session may write: nowhere, in its folder alone, or in what Ask gives: its folder and what the
 * config adds to that.
 */
export type Writes = 'none' | 'folder' | 'ask'

export interface ReadLimit {
  /** The name of the operator's profile. */
  profile: string
  /**
   * `listed`: it says what may be read, and the rest is hidden. Codex cannot keep that beside a sandbox,
   * as it does files that are `denied`.
   */
  hides: 'listed' | 'denied'
}

/** What holds a thread to the operator's profile, as Harnu notes it for when the thread is opened again. */
export interface HeldProfile {
  type: 'profile'
  /** Undefined when Harnu could not read which one counted. */
  profile?: string
  writes: Writes
}

/** Why a session does not open, in words for the operator. */
export class UnknownReadLimit extends Error {
  constructor(what: string, todo: string) {
    super(`${what}, so Harnu cannot tell which files it hides from Codex. ${todo}`)
  }
}

export const noSettings = (): Error =>
  new UnknownReadLimit(
    'Codex did not say what its settings are, and a permission profile may be among them',
    'Check Codex’s config.toml, then start the session again.'
  )
const noProfile = (name?: string): Error =>
  new UnknownReadLimit(
    `Codex uses ${name === undefined ? 'a permission profile' : `the permission profile "${name}"`}, which Harnu cannot read`,
    'Start the session yourself with the posture Default, or change default_permissions in Codex’s config.'
  )

/** What Codex's built-in profiles say, as far as another can build on them. */
const BUILT_IN = new Map<string, Files>([
  [':read-only', { ':root': 'read' }],
  [
    ':workspace',
    {
      ':root': 'read',
      ':workspace_roots': { '.': 'write' },
      ':tmpdir': 'write',
      ':slash_tmp': 'write'
    }
  ]
])

/** What `workspace-write` keeps read-only in a folder it may write in. */
const PROTECTED = ['.git', '.agents', '.codex', '.aws']

/** Where Codex lets a command write on a Mac, in any profile with `:minimal` that does not name them. */
const MINIMAL_WRITES = process.platform === 'darwin' ? ['/private/tmp', '/private/var/tmp'] : []

const accessOf = (v: unknown): Access | undefined =>
  v === 'none' ? 'deny' : v === 'read' || v === 'write' || v === 'deny' ? v : undefined

/** The configs that count, the highest first. */
function layersOf(answer: unknown): Table[] {
  const layers = isTable(answer) ? answer.layers : undefined
  if (!Array.isArray(layers) || !isTable((answer as Table).config)) {
    throw noSettings()
  }
  return layers.flatMap((l) =>
    isTable(l) && l.disabledReason == null && isTable(l.config) ? [l.config] : []
  )
}

/** The name of the profile Codex uses here. Undefined when it uses a sandbox mode, or neither is set. */
function chosen(answer: unknown): string | undefined {
  const layer = layersOf(answer).find(
    (c) => c.sandbox_mode != null || c.default_permissions != null
  )
  const name = layer?.default_permissions ?? undefined
  if (name !== undefined && typeof name !== 'string') {
    throw noProfile()
  }
  return name
}

/** The profiles of the config, by name. */
function profilesIn(answer: unknown): Table {
  const { permissions } = ((answer as Table | null)?.config ?? {}) as Table
  return isTable(permissions) ? permissions : {}
}

interface Resolved {
  files: Files
  /** The folders it adds to the session's own. */
  roots: string[]
  network: boolean
}

/** The profile with everything it builds on: the nearer one wins, path by path. */
function resolved(answer: unknown, name: string): Resolved {
  const cannot = (): Error => noProfile(name)
  const all = profilesIn(answer)
  const chain: Table[] = []
  const files: Files = {}
  const seen = new Set<string>()
  for (let at: unknown = name; at != null;) {
    if (typeof at !== 'string' || seen.has(at)) throw cannot()
    seen.add(at)
    const builtIn = BUILT_IN.get(at)
    if (builtIn) {
      Object.assign(files, structuredClone(builtIn))
      break
    }
    const profile = Object.hasOwn(all, at) ? all[at] : undefined
    if (!isTable(profile)) throw cannot()
    chain.unshift(profile)
    at = profile.extends
  }
  const roots = new Map<string, boolean>()
  let network = false
  for (const { filesystem, workspace_roots, network: net } of chain) {
    for (const t of [filesystem, workspace_roots, net]) if (t != null && !isTable(t)) throw cannot()
    for (const [path, v] of Object.entries((filesystem ?? {}) as Table)) {
      if (path === 'glob_scan_max_depth') continue
      const flat = accessOf(v)
      if (flat) {
        files[path] = flat
        continue
      }
      if (!isTable(v)) throw cannot()
      const before = files[path]
      const scoped = (files[path] = typeof before === 'object' ? before : {})
      for (const [below, a] of Object.entries(v)) {
        const access = accessOf(a)
        if (!access) throw cannot()
        scoped[below] = access
      }
    }
    for (const [root, on] of Object.entries((workspace_roots ?? {}) as Table)) {
      roots.set(root, on === true)
    }
    const on = (net as Table | undefined | null)?.enabled
    if (typeof on === 'boolean') network = on
  }
  return { files, roots: [...roots].filter(([, on]) => on).map(([root]) => root), network }
}

interface Entry {
  path: string
  below?: string
  access: Access
}

const entriesOf = (files: Files): Entry[] =>
  Object.entries(files).flatMap(([path, v]) =>
    typeof v === 'string'
      ? [{ path, access: v }]
      : Object.entries(v).map(([below, access]) => ({ path, below, access }))
  )

/** The operator's read limit where this answer to `config/read` is for, or undefined when there is none. */
export function readLimit(answer: unknown): ReadLimit | undefined {
  const profile = chosen(answer)
  if (profile === undefined || profile === ':danger-full-access' || BUILT_IN.has(profile)) {
    return undefined
  }
  const entries = entriesOf(resolved(answer, profile).files)
  const all = entries.some(
    ({ path, below, access }) =>
      (path === ':root' || path === '/') && (below ?? '.') === '.' && access !== 'deny'
  )
  if (!all) return { profile, hides: 'listed' }
  return entries.some((e) => e.access === 'deny') ? { profile, hides: 'denied' } : undefined
}

/**
 * The same, asked of Codex. A profile the organization manages is not in the config. Where it allows only
 * some, Codex holds every thread to one of them, whatever a request names, so Harnu need not. Seen on
 * 0.180.0, on Linux with the profile in `/etc/codex/requirements.toml`; no eval has it, since that file is
 * the whole computer's.
 */
export async function askReadLimit(
  config: Promise<unknown>,
  requirements: () => Promise<unknown>
): Promise<ReadLimit | undefined> {
  const answer = await config.catch((err: unknown) => {
    // Its error can quote a line of the config.
    throw wasDropped(err) ? err : noSettings()
  })
  const name = chosen(answer)
  if (name !== undefined && !name.startsWith(':') && !Object.hasOwn(profilesIn(answer), name)) {
    const says = (await requirements().catch(() => undefined)) as {
      requirements?: { allowedPermissionProfiles?: Record<string, unknown> | null } | null
    } | null
    const allowed = says?.requirements?.allowedPermissionProfiles
    if (isTable(allowed) && allowed[name] === true) return undefined
  }
  return readLimit(answer)
}

/** The path itself, whatever links lead there; of one that does not exist, as far as it does. */
function real(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    const up = dirname(path)
    return up === path ? path : join(real(up), basename(path))
  }
}

/** Whether `path` is `folder` or in it. */
function isIn(path: string, folder: string): boolean {
  const way = relative(folder, path)
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way)
}

const fromHome = (path: string): string =>
  path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path

const GLOB = /[*?[\]]/

/** The folders an entry is about, as far as they can be named: none for a pattern. */
function foldersOf({ path, below = '.' }: Entry, cwd: string, roots: string[]): string[] {
  const at = (folder: string): string[] => {
    const full = resolve(folder, fromHome(below)).replace(/[\\/]\*\*$/, '')
    return GLOB.test(full) ? [] : [real(full)]
  }
  switch (path) {
    case ':root':
      return at('/')
    case ':workspace_roots':
    case ':project_roots':
      return [cwd, ...roots].flatMap(at)
    case ':tmpdir':
      return at(tmpdir())
    case ':slash_tmp':
      return at('/tmp')
    default:
      return path.startsWith(':') ? [] : at(resolve(cwd, fromHome(path)))
  }
}

/** What the config says of the sandbox Ask gives, which then counts beside the profile too. */
function given(answer: unknown): { roots: string[]; network: boolean; tmp: string[] } {
  const config = (answer as { config: Table }).config.sandbox_workspace_write
  const own = isTable(config) ? config : {}
  const roots = Array.isArray(own.writable_roots) ? own.writable_roots : []
  return {
    roots: roots.filter((r) => typeof r === 'string'),
    network: own.network_access === true,
    tmp: [
      ...(own.exclude_tmpdir_env_var === true ? [] : [tmpdir()]),
      ...(own.exclude_slash_tmp === true ? [] : ['/tmp'])
    ]
  }
}

/**
 * The keys of `config.toml` that hold a thread of this profile to `writes`. Codex lays them over the
 * profile, so only what changes is in them.
 */
export function heldTo(
  answer: unknown,
  { profile, writes, cwd }: { profile: string; writes: Writes; cwd: string }
): Record<string, unknown> {
  const own = resolved(answer, profile)
  const { roots: added, network, tmp } = given(answer)
  const more = own.roots.map((r) => resolve(cwd, fromHome(r)))
  const allowed = (writes === 'none' ? [] : [cwd, ...(writes === 'ask' ? added : []), ...tmp]).map(
    (p) => real(resolve(cwd, fromHome(p)))
  )
  const before = entriesOf(own.files).map((e) => ({ ...e, at: foldersOf(e, cwd, more) }))
  const mayWrite = (path: string): boolean => {
    const within = allowed.filter((a) => isIn(path, a)).sort((a, b) => b.length - a.length)[0]
    return within !== undefined && !PROTECTED.includes(relative(within, path).split(sep)[0]!)
  }
  const after = before.map((e) => {
    const stays = e.at.length > 0 && e.at.every(mayWrite)
    return e.access === 'write' && !stays ? { ...e, access: 'read' as const } : e
  })
  const files: Files = {}
  const set = (e: Entry, access: Access): void => {
    const { path } = e
    // Instead of a table a string would take the place of all it says, and so of what it hides.
    const below = e.below ?? (typeof own.files[path] === 'object' ? '.' : undefined)
    if (below === undefined) files[path] = access
    else {
      const scoped = files[path]
      files[path] = { ...(typeof scoped === 'object' ? scoped : {}), [below]: access }
    }
  }
  for (const [i, e] of after.entries()) if (e.access !== before[i]!.access) set(e, 'read')
  // What lost its right to write with a larger folder, and may be written.
  for (const a of allowed) {
    if (accessAt(a, before) === 'write' && accessAt(a, after) !== 'write') {
      set({ path: a, access: 'write' }, 'write')
      after.push({ path: a, access: 'write', at: [a] })
    }
  }
  for (const a of allowed) {
    for (const name of PROTECTED) {
      const path = join(a, name)
      if (accessAt(path, after) === 'write') set({ path, access: 'read' }, 'read')
    }
  }
  if (after.some((e) => e.path === ':minimal' && e.access === 'read')) {
    for (const path of MINIMAL_WRITES) {
      if (accessAt(path, after) === undefined && !allowed.includes(path)) {
        set({ path, access: 'read' }, 'read')
      }
    }
  }
  return {
    permissions: {
      [profile]: {
        ...(Object.keys(files).length ? { filesystem: files } : {}),
        network: { enabled: own.network && network && writes === 'ask' }
      }
    }
  }
}

/** What the profile lets be done at a path: the nearest entry counts, of two the one Codex takes. */
function accessAt(path: string, entries: Array<Entry & { at: string[] }>): Access | undefined {
  const rank: Access[] = ['read', 'write', 'deny']
  let best: { depth: number; access: Access } | undefined
  for (const { at, access } of entries) {
    for (const folder of at) {
      if (!isIn(path, folder)) continue
      const depth = folder.length
      if (
        !best ||
        depth > best.depth ||
        (depth === best.depth && rank.indexOf(access) > rank.indexOf(best.access))
      ) {
        best = { depth, access }
      }
    }
  }
  return best?.access
}

/** Whether a thread has one of the operator's profiles, by an answer of Codex, and which. */
export const profileOf = (answer: unknown): string | undefined => {
  const { activePermissionProfile: active } = (answer ?? {}) as {
    activePermissionProfile?: { id?: unknown } | null
  }
  return typeof active?.id === 'string' ? active.id : undefined
}

/** Whether an answer of Codex has the thread in the profile, with no more than Harnu lets it do. */
export function isHeld(
  answer: unknown,
  { profile, writes }: HeldProfile,
  config: Record<string, unknown>
): boolean {
  const { sandbox } = (answer ?? {}) as { sandbox?: unknown }
  if (!isTable(sandbox) || profile === undefined || profileOf(answer) !== profile) return false
  const sent = (config.permissions as Record<string, { network: { enabled: boolean } }>)[profile]!
  if (sandbox.networkAccess === true && !sent.network.enabled) return false
  return sandbox.type === 'readOnly' || (sandbox.type === 'workspaceWrite' && writes !== 'none')
}
