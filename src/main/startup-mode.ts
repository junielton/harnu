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
 * An agent carries a permission mode of its own, and neither the CLI's help nor its settings say how
 * that ranks against a flag or a setting, so `--agent` or an `agent` setting makes it `unknown`. So
 * does `--bare`, and `--safe-mode` with no mode flag (with one, its help says permissions work
 * normally).
 *
 * The answer may overstate what runs unasked and must never understate it: a file that could set
 * the mode and cannot be read, or says something unknown, makes it `unknown`.
 *
 * {@link settingsNameEndpoint} reads the same files for an endpoint of the operator's own.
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

/** What one layer says. */
interface Read {
  /** A mode, `''` for none, `null` when it cannot be told. */
  mode: string | null
  /** It names an agent, or it cannot be told that it does not. */
  agent: boolean
}
const NOTHING: Read = { mode: '', agent: false }
const UNTOLD: Read = { mode: null, agent: true }

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** `permissions.defaultMode` and `agent` of one settings text. */
function readIn(text: string): Read {
  if (!text.trim()) return NOTHING
  try {
    const settings: unknown = JSON.parse(text)
    if (!isObject(settings)) return UNTOLD
    const agent = settings.agent !== undefined && settings.agent !== ''
    const permissions = settings.permissions
    if (permissions === undefined) return { mode: '', agent }
    if (!isObject(permissions)) return { mode: null, agent }
    const mode = permissions.defaultMode
    if (mode === undefined) return { mode: '', agent }
    return { mode: typeof mode === 'string' && MODES.includes(mode) ? mode : null, agent }
  } catch {
    return UNTOLD
  }
}

const missing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT'

/** The same of a file; a missing one sets none unless it was asked for by name. */
async function readOfFile(file: string, asked = false): Promise<Read> {
  try {
    return readIn(await readFile(file, 'utf8'))
  } catch (err) {
    return !asked && missing(err) ? NOTHING : UNTOLD
  }
}

/** Managed settings and their drop-ins, in order; `null` when those cannot be listed. */
async function managedFiles(file: string): Promise<string[] | null> {
  const dir = `${file.replace(/\.json$/, '')}.d`
  try {
    const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
    return [file, ...names.map((n) => join(dir, n))]
  } catch (err) {
    return missing(err) ? [file] : null
  }
}

/** Managed settings with their drop-ins, the last file that sets a mode winning. */
async function managedRead(file: string): Promise<Read> {
  const files = await managedFiles(file)
  if (files === null) return UNTOLD
  const reads = await Promise.all(files.map((f) => readOfFile(f)))
  const modes = reads.map((r) => r.mode)
  return {
    mode: modes.includes(null) ? null : (modes.filter(Boolean).at(-1) ?? ''),
    agent: reads.some((r) => r.agent)
  }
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

const projectFile = (folder: string): string => join(folder, '.claude', 'settings.json')

async function projectRead(file: string): Promise<Read> {
  const read = await readOfFile(file)
  return read.mode && NOT_FROM_A_PROJECT.has(read.mode) ? { ...read, mode: '' } : read
}

/** The folder's and the main checkout's local files; `null` when the latter cannot be told. */
async function localFiles(folder: string): Promise<string[] | null> {
  const root = await localRoot(folder)
  if (root === null) return null
  return [...new Set([root, folder])].map((d) => join(d, '.claude', 'settings.local.json'))
}

/** Of two local files that differ, the looser one. */
async function localRead(folder: string): Promise<Read> {
  const files = await localFiles(folder)
  if (files === null) return UNTOLD
  const reads = await Promise.all(files.map(projectRead))
  const modes = reads.map((r) => r.mode)
  return {
    mode: modes.includes(null) ? null : (MODES.find((m) => modes.includes(m)) ?? ''),
    agent: reads.some((r) => r.agent)
  }
}

export async function startupModeOf(
  config: ClaudeBootConfig,
  folder: string,
  files: SettingsFiles = defaultFiles(folder)
): Promise<StartupMode> {
  const argv = buildClaudeArgs([], { ...config, prePrompt: undefined })
  const has = (name: string): boolean => argv.some((a) => a === name || a.startsWith(`${name}=`))
  const flag = valuesOf(argv, '--permission-mode').at(-1)
  // Nothing is looser, so whatever else is set cannot make this an understatement.
  if (has('--dangerously-skip-permissions') || flag === 'bypassPermissions') {
    return { kind: 'mode', mode: 'bypassPermissions' }
  }
  if (has('--agent') || has('--bare') || (has('--safe-mode') && !flag)) return { kind: 'unknown' }

  const sources = valuesOf(argv, '--setting-sources').at(-1)
  const applies = (source: string): boolean =>
    sources === undefined || sources.split(',').some((s) => s.trim() === source)
  const named = valuesOf(argv, '--settings').at(-1)?.trim()
  // Highest precedence first; the first one that sets a mode, or cannot be told, decides.
  const layers = await Promise.all([
    managedRead(files.managed),
    !named
      ? NOTHING
      : named.startsWith('{')
        ? readIn(named)
        : readOfFile(resolve(folder, named), true),
    applies('local') ? localRead(folder) : NOTHING,
    applies('project') ? projectRead(projectFile(folder)) : NOTHING,
    applies('user') ? readOfFile(files.user) : NOTHING
  ])
  if (layers.some((l) => l.agent)) return { kind: 'unknown' }
  if (flag) return { kind: 'mode', mode: flag }
  for (const { mode } of layers) {
    if (mode === null) return { kind: 'unknown' }
    if (mode) return { kind: 'mode', mode }
  }
  return { kind: 'mode', mode: 'auto', unset: true }
}

/** Whether one settings text sets `ANTHROPIC_BASE_URL`, or cannot be told not to. */
function endpointIn(text: string): boolean {
  if (!text.trim()) return false
  try {
    const settings: unknown = JSON.parse(text)
    if (!isObject(settings)) return true
    if (settings.env === undefined) return false
    if (!isObject(settings.env)) return true
    const url = settings.env.ANTHROPIC_BASE_URL
    return url !== undefined && url !== ''
  } catch {
    return true
  }
}

async function endpointInFile(file: string, asked = false): Promise<boolean> {
  try {
    return endpointIn(await readFile(file, 'utf8'))
  } catch (err) {
    return asked || !missing(err)
  }
}

/**
 * Whether any Claude Code settings a session of the folder may read send it to an endpoint of the
 * operator's own. It decides whether a transcript may go to the default account, so it errs to
 * `true`: for a file that is there and cannot be read, and for one `--setting-sources` leaves out.
 */
export async function settingsNameEndpoint(
  config: ClaudeBootConfig,
  folder: string,
  files: SettingsFiles = defaultFiles(folder)
): Promise<boolean> {
  const argv = buildClaudeArgs([], { ...config, prePrompt: undefined })
  const named = valuesOf(argv, '--settings').at(-1)?.trim()
  if (named) {
    const inline = named.startsWith('{')
    if (inline ? endpointIn(named) : await endpointInFile(resolve(folder, named), true)) return true
  }
  const managed = await managedFiles(files.managed)
  const local = await localFiles(folder)
  if (managed === null || local === null) return true
  const all = [...managed, ...local, projectFile(folder), files.user]
  return (await Promise.all(all.map((f) => endpointInFile(f)))).includes(true)
}
