/**
 * Automations P6 S-8 — the permission mode a new session of a folder starts with, for the places
 * that disclose it before a worker starts. It reads the argv Harnu would really launch
 * (`buildClaudeArgs` of the merged boot config) and, when that sets no mode, the
 * `permissions.defaultMode` of the settings files as Claude Code reads them (2.1.358):
 *
 *   - with none set, an interactive session starts in `auto` (since 2.1.283/284);
 *   - `bypassPermissions` and `auto` are ignored in project and local settings (since 2.1.257);
 *   - local settings belong to the repository's main checkout, also for a worktree or a subfolder.
 *
 * The answer may overstate what runs unasked and must never understate it: a file that could set
 * the mode and cannot be read, or says something unknown, makes it `unknown`.
 *
 * Electron-free.
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildClaudeArgs, type ClaudeBootConfig } from './claude-args'
import { claudeSettingsPath } from './claude-settings'
import { mainCheckoutRoot } from './data-dir'

export type StartupMode =
  /** `unset`: nothing sets a mode, so it is Claude Code's `auto`. */
  { kind: 'mode'; mode: string; unset?: true } | { kind: 'unknown' }

export interface SettingsFiles {
  user: string
  /** `managed-settings.json`; its drop-ins are in the `.d` folder beside it. */
  managed: string
}

const MANAGED: Partial<Record<NodeJS.Platform, string>> = {
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  win32: 'C:\\Program Files\\ClaudeCode\\managed-settings.json'
}

/** `claude` is spawned directly with main's environment, so its `CLAUDE_CONFIG_DIR` is ours. */
function defaultFiles(folder: string): SettingsFiles {
  const dir = process.env.CLAUDE_CONFIG_DIR
  return {
    user: dir ? resolve(folder, dir, 'settings.json') : claudeSettingsPath(),
    managed: MANAGED[process.platform] ?? '/etc/claude-code/managed-settings.json'
  }
}

/** Every value of `flag` in the option part of an argv. */
function valuesOf(args: readonly string[], flag: string): string[] {
  return args.flatMap((arg, i) => {
    if (arg === flag) return args[i + 1] === undefined ? [] : [args[i + 1]!]
    return arg.startsWith(`${flag}=`) ? [arg.slice(flag.length + 1)] : []
  })
}

/** Loosest first: of two modes that may both apply, the earlier one is named. */
const MODES = ['bypassPermissions', 'auto', 'acceptEdits', 'default', 'manual', 'plan', 'dontAsk']
/** The CLI takes these from no file a repository can carry. */
const NOT_FROM_A_PROJECT = new Set(['bypassPermissions', 'auto'])

/** What one layer says: a mode, `''` for none, `null` when it cannot be told. */
type Read = string | null

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `permissions.defaultMode` of one settings text. */
function modeIn(text: string): Read {
  if (!text.trim()) return ''
  try {
    const settings: unknown = JSON.parse(text)
    if (!isObject(settings)) return null
    const permissions = settings.permissions
    if (permissions === undefined) return ''
    if (!isObject(permissions)) return null
    const mode = permissions.defaultMode
    if (mode === undefined) return ''
    return typeof mode === 'string' && MODES.includes(mode) ? mode : null
  } catch {
    return null
  }
}

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'

/** The same of a file; a missing one sets none unless it was asked for by name. */
async function modeOfFile(file: string, asked = false): Promise<Read> {
  try {
    return modeIn(await readFile(file, 'utf8'))
  } catch (err) {
    return !asked && missing(err) ? '' : null
  }
}

/** Managed settings with their drop-ins, the last file that sets a mode winning. */
async function managedMode(file: string): Promise<Read> {
  const dir = `${file.replace(/\.json$/, '')}.d`
  let names: string[] = []
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
  } catch (err) {
    if (!missing(err)) return null
  }
  const reads = await Promise.all(
    [file, ...names.map((n) => join(dir, n))].map((f) => modeOfFile(f))
  )
  return reads.includes(null) ? null : (reads.filter(Boolean).at(-1) ?? '')
}

/**
 * The folder whose `.claude/settings.local.json` Claude Code resolves to: the repository's main
 * checkout, the folder itself outside git, `null` when that cannot be told.
 */
async function localRoot(folder: string): Promise<string | null> {
  const root = mainCheckoutRoot(folder)
  if (!root) return folder
  const dotGit = join(root, '.git')
  try {
    if ((await stat(dotGit)).isDirectory()) return root
    // A `.git` file that was not followed: only a submodule's is a root of its own.
    const gitDir = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim()
    if (!gitDir || !(await stat(resolve(root, gitDir))).isDirectory()) return null
    await stat(join(resolve(root, gitDir), 'commondir'))
    return null
  } catch (err) {
    return missing(err) && (err as NodeJS.ErrnoException).path?.endsWith('commondir') ? root : null
  }
}

async function projectMode(file: string): Promise<Read> {
  const mode = await modeOfFile(file)
  return mode && NOT_FROM_A_PROJECT.has(mode) ? '' : mode
}

/** The folder's and the main checkout's local files; of two that differ, the looser one. */
async function localMode(folder: string): Promise<Read> {
  const root = await localRoot(folder)
  if (root === null) return null
  const reads = await Promise.all(
    [...new Set([root, folder])].map((d) => projectMode(join(d, '.claude', 'settings.local.json')))
  )
  if (reads.includes(null)) return null
  return MODES.find((m) => reads.includes(m)) ?? ''
}

export async function startupModeOf(
  config: ClaudeBootConfig,
  folder: string,
  files: SettingsFiles = defaultFiles(folder)
): Promise<StartupMode> {
  const argv = buildClaudeArgs([], { ...config, prePrompt: undefined })
  if (argv.includes('--dangerously-skip-permissions')) {
    return { kind: 'mode', mode: 'bypassPermissions' }
  }
  const flag = valuesOf(argv, '--permission-mode').at(-1)
  if (flag) return { kind: 'mode', mode: flag }

  const sources = valuesOf(argv, '--setting-sources').at(-1)
  const reads = (source: string): boolean =>
    sources === undefined || sources.split(',').some((s) => s.trim() === source)
  const named = valuesOf(argv, '--settings').at(-1)?.trim()
  // Highest precedence first; the first one that sets a mode, or cannot be told, decides.
  const layers: Array<() => Promise<Read>> = [
    () => managedMode(files.managed),
    ...(named
      ? [
          async () =>
            named.startsWith('{') ? modeIn(named) : modeOfFile(resolve(folder, named), true)
        ]
      : []),
    ...(reads('local') ? [() => localMode(folder)] : []),
    ...(reads('project') ? [() => projectMode(join(folder, '.claude', 'settings.json'))] : []),
    ...(reads('user') ? [() => modeOfFile(files.user)] : [])
  ]
  for (const layer of layers) {
    const mode = await layer()
    if (mode === null) return { kind: 'unknown' }
    if (mode) return { kind: 'mode', mode }
  }
  return { kind: 'mode', mode: 'auto', unset: true }
}
