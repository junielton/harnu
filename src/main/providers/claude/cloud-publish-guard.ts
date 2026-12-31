/**
 * "Keep artifacts local" for Claude Code (spec docs/specs/2026-12-30-artifacts, S-7).
 *
 * Three values in a checkout's `.claude/settings.local.json` close the two publishing doors: the
 * built-in tool (`enableArtifact`, and a deny rule for a CLI older than that key) and the whole
 * `claude-artifacts` MCP server. They are spelled here and nowhere else.
 *
 * The file is the operator's: every write is a merge that keeps the other keys and their order, a
 * file that does not parse is left as it is, and nothing is written through a link unless it leads
 * to the settings file of another checkout of the same list.
 */
import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type { CloudPublishGuardResult, CloudPublishGuardState } from '../../../shared/agent-adapter'
import { withSettingsLock } from '../../claude-settings'
import { appendExcludeRules } from '../../data-dir'
import { atomicWriteFile } from '../../mcp/atomic-write'

const SETTINGS_DIR = '.claude'
const SETTINGS_NAME = 'settings.local.json'
const SETTINGS_FILE = path.join(SETTINGS_DIR, SETTINGS_NAME)
const DENY = ['Artifact', 'mcp__claude-artifacts']
const NEW_FILE_MODE = 0o644
/** The settings file as git spells it, from the root of a checkout. */
const SETTINGS_PATHSPEC = `${SETTINGS_DIR}/${SETTINGS_NAME}`

const runFile = promisify(execFile)

type Settings = Record<string, unknown>

interface Loaded {
  data: Settings
  mode: number
}

const isObject = (v: unknown): v is Settings =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'

const denyOf = (data: Settings): unknown[] =>
  isObject(data.permissions) && Array.isArray(data.permissions.deny) ? data.permissions.deny : []

const blocks = (data: Settings): boolean =>
  data.enableArtifact === false && DENY.every((rule) => denyOf(data).includes(rule))

/** The next file content, or null when it already says what is asked. */
function withGuard(data: Settings, on: boolean): Settings | null {
  const deny = denyOf(data)
  const permissions = isObject(data.permissions) ? data.permissions : {}
  if (on) {
    if (blocks(data)) return null
    const added = DENY.filter((rule) => !deny.includes(rule))
    return {
      ...data,
      enableArtifact: false,
      permissions: { ...permissions, deny: [...deny, ...added] }
    }
  }
  const kept = deny.filter((rule) => !DENY.includes(rule as string))
  const ownsSwitch = data.enableArtifact === false
  if (!ownsSwitch && kept.length === deny.length) return null
  const next: Settings = { ...data }
  if (ownsSwitch) delete next.enableArtifact
  if (kept.length !== deny.length) next.permissions = { ...permissions, deny: kept }
  return next
}

/**
 * The real file behind a checkout's settings path, whether or not it exists yet. Null when a link on
 * the way leads anywhere but to a settings path of `allowed`.
 */
async function targetOf(own: string, allowed: ReadonlySet<string>): Promise<string | null> {
  const accept = (real: string): string | null => (real === own || allowed.has(real) ? real : null)
  try {
    return accept(await realpath(own))
  } catch (err) {
    if (!missing(err)) return null
  }
  // Nothing there, or a link to nowhere.
  try {
    await lstat(own)
    return null
  } catch (err) {
    if (!missing(err)) return null
  }
  const dir = path.dirname(own)
  try {
    await lstat(dir)
  } catch (err) {
    return missing(err) ? own : null
  }
  try {
    return accept(path.join(await realpath(dir), SETTINGS_NAME))
  } catch {
    return null
  }
}

/** Null when the file must be left alone: not a regular file, unreadable, or not a settings object. */
async function load(file: string): Promise<Loaded | null> {
  let mode = NEW_FILE_MODE
  let raw: string
  try {
    const info = await stat(file)
    if (!info.isFile()) return null
    mode = info.mode & 0o777
    raw = await readFile(file, 'utf8')
  } catch (err) {
    return missing(err) ? { data: {}, mode } : null
  }
  if (raw.trim() === '') return { data: {}, mode }
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(data)) return null
  const { permissions } = data
  if (permissions !== undefined && !isObject(permissions)) return null
  if (isObject(permissions) && permissions.deny !== undefined && !Array.isArray(permissions.deny)) {
    return null
  }
  return { data, mode }
}

interface Checkout {
  checkout: string
  /** Null when the settings file cannot be used. */
  target: string | null
  loaded: Loaded | null
}

async function inspect(checkouts: string[]): Promise<Checkout[]> {
  const roots = await Promise.all(
    checkouts.map(async (checkout) => ({
      checkout,
      own: await realpath(checkout).then(
        (root) => path.join(root, SETTINGS_FILE),
        () => null
      )
    }))
  )
  const allowed = new Set(roots.flatMap((r) => (r.own ? [r.own] : [])))
  return Promise.all(
    roots.map(async ({ checkout, own }) => {
      const target = own ? await targetOf(own, allowed) : null
      return { checkout, target, loaded: target ? await load(target) : null }
    })
  )
}

/**
 * A file git neither ignores nor tracks makes a worktree look dirty, which stops its removal. Such a
 * file goes to the repo's local exclude, never to a tracked `.gitignore`. Best effort.
 */
async function excludeFromGit(checkout: string): Promise<void> {
  const answers = (...args: string[]): Promise<boolean> =>
    runFile('git', ['-C', checkout, ...args], { windowsHide: true, timeout: 10_000 }).then(
      () => true,
      () => false
    )
  if (await answers('ls-files', '--error-unmatch', SETTINGS_PATHSPEC)) return
  if (await answers('check-ignore', '-q', SETTINGS_PATHSPEC)) return
  await appendExcludeRules(checkout, [`/${SETTINGS_PATHSPEC}`]).catch(() => undefined)
}

export async function readCloudPublishGuard(checkouts: string[]): Promise<CloudPublishGuardState> {
  const seen = await inspect(checkouts)
  const unreadable = seen.filter((c) => !c.loaded).map((c) => c.checkout)
  const without = seen.filter((c) => c.loaded && !blocks(c.loaded.data)).map((c) => c.checkout)
  return {
    on: seen.length > 0 && unreadable.length === 0 && without.length === 0,
    missing: without,
    unreadable,
    file: SETTINGS_FILE
  }
}

export async function setCloudPublishGuard(
  checkouts: string[],
  on: boolean
): Promise<CloudPublishGuardResult> {
  // Every file is read before any is written.
  const seen = await inspect(checkouts)
  const unreadable = seen.filter((c) => !c.loaded).map((c) => c.checkout)
  if (unreadable.length > 0) return { ok: false, reason: 'unreadable', failed: unreadable }

  // Excluded before the file appears.
  if (on) {
    for (const c of seen) {
      if (withGuard(c.loaded!.data, true)) await excludeFromGit(c.checkout)
    }
  }

  const failed: string[] = []
  for (const target of new Set(seen.map((c) => c.target as string))) {
    try {
      await withSettingsLock(target, async () => {
        // Read again under the lock: the file may have changed since the check above.
        const now = await load(target)
        if (!now) throw new Error('settings changed and no longer parse')
        const next = withGuard(now.data, on)
        if (!next) return
        await mkdir(path.dirname(target), { recursive: true })
        await atomicWriteFile(target, `${JSON.stringify(next, null, 2)}\n`, now.mode)
      })
    } catch {
      failed.push(...seen.filter((c) => c.target === target).map((c) => c.checkout))
    }
  }
  return failed.length > 0 ? { ok: false, reason: 'write-failed', failed } : { ok: true }
}
